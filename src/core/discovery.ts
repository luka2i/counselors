import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  resolve,
  win32,
} from 'node:path';
import crossSpawn from 'cross-spawn';
import {
  checkReportNames,
  DISCOVERY_TIMEOUT,
  getExtendedSearchPaths,
  VERSION_TIMEOUT,
} from '../constants.js';
import type { Config, DiscoveryResult } from '../types.js';
import { diagnosticEnv } from './provider-env.js';

const DEFAULT_WINDOWS_EXTENSIONS = ['.com', '.exe', '.bat', '.cmd'];

/** Parse PATHEXT into normalized executable extensions for Windows scanning. */
export function getWindowsExecutableExtensions(
  pathext = process.env.PATHEXT,
): string[] {
  const parsed = (pathext ?? DEFAULT_WINDOWS_EXTENSIONS.join(';'))
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter(Boolean)
    .map((ext) => (ext.startsWith('.') ? ext : `.${ext}`));

  const unique = [...new Set(parsed)];
  for (const required of DEFAULT_WINDOWS_EXTENSIONS) {
    if (!unique.includes(required)) unique.push(required);
  }

  return unique;
}

/** Build candidate binary paths for stage-2 discovery scanning. */
export function buildBinaryCandidatesForScan(
  dir: string,
  command: string,
  platform: NodeJS.Platform = process.platform,
  pathext = process.env.PATHEXT,
): string[] {
  if (platform !== 'win32') {
    return [join(dir, command)];
  }

  const lowerCommand = command.toLowerCase();
  const extensions = getWindowsExecutableExtensions(pathext);
  const hasKnownExtension = extensions.some((ext) =>
    lowerCommand.endsWith(ext),
  );
  if (hasKnownExtension) {
    return [join(dir, command)];
  }

  return [
    ...extensions.map((ext) => join(dir, `${command}${ext}`)),
    join(dir, command),
  ];
}

/**
 * Two-stage binary discovery:
 * 1. `which <command>` via execSync
 * 2. Manual scan of extended paths
 */
export function findBinary(command: string): string | null {
  // Saved profiles usually contain a full path. Check that exact location
  // even if which/where is unavailable. Never substitute a different CLI.
  const accessMode =
    process.platform === 'win32' ? constants.F_OK : constants.X_OK;
  if (!command.trim() || command.includes('\0')) return null;
  if (
    isAbsolute(command) ||
    command.includes('/') ||
    (process.platform === 'win32' && /[\\:]/.test(command))
  ) {
    command = resolve(command);
    for (const candidate of buildBinaryCandidatesForScan(
      dirname(command),
      basename(command),
    )) {
      try {
        accessSync(candidate, accessMode);
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // A Windows launcher may need a PATHEXT suffix.
      }
    }
    return null;
  }
  // Stage 1: which (Unix) / where (Windows)
  const lookupCmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const result = execFileSync(lookupCmd, [command], {
      env: diagnosticEnv(),
      timeout: DISCOVERY_TIMEOUT,
      stdio: ['pipe', 'pipe', 'pipe'],
      encoding: 'utf-8',
    })
      .trim()
      .split('\n')[0]
      .trim(); // `where` on Windows may return multiple lines
    if (result) return result;
  } catch {
    // not found via lookup, continue to stage 2
  }

  // Stage 2: extended path scan
  const searchPaths = [
    ...getPathEntries(),
    ...getExtendedSearchPaths(),
    ...getNvmPaths(),
    ...getFnmPaths(),
  ];
  const uniqueSearchPaths = [...new Set(searchPaths)];

  for (const dir of uniqueSearchPaths) {
    for (const candidate of buildBinaryCandidatesForScan(dir, command)) {
      try {
        accessSync(candidate, accessMode);
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // not found here, continue
      }
    }
  }

  return null;
}

// Bind each planned recipient to its checked executable before spending any
// calls. Keep this selection local to the invocation, including for --from.
export function pinExecutables(config: Config, ids: string[]): Config {
  const tools = { ...config.tools };
  for (const id of new Set(ids)) {
    checkReportNames([id]);
    const tool = tools[id];
    const binary = findBinary(tool.binary);
    if (!binary)
      throw new Error(`Profile "${id}" executable not found. No calls made.`);
    if (
      !tool.custom &&
      ((tool.adapter ?? id) === 'grok' || tool.adapter === 'cursor')
    )
      verifyGrokAlias(binary, tool.adapter === 'cursor');
    tools[id] = { ...tool, binary: resolve(binary) };
  }
  return { ...config, tools };
}

/** Split PATH into normalized directories for stage-2 lookup fallback. */
function getPathEntries(pathEnv = process.env.PATH): string[] {
  if (!pathEnv) return [];

  return pathEnv
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
}

/**
 * Get NVM version bin directories by resolving the default alias.
 */
function getNvmPaths(): string[] {
  const home = homedir();
  const nvmDir = join(home, '.nvm');
  const aliasFile = join(nvmDir, 'alias', 'default');

  if (!existsSync(aliasFile)) return [];

  try {
    let alias = readFileSync(aliasFile, 'utf-8').trim();

    // Resolve LTS aliases: lts/iron -> read ~/.nvm/alias/lts/iron
    if (alias.startsWith('lts/')) {
      const ltsName = alias.slice(4);
      const ltsFile = join(nvmDir, 'alias', 'lts', ltsName);
      if (existsSync(ltsFile)) {
        alias = readFileSync(ltsFile, 'utf-8').trim();
      }
    }

    // Find matching version directory
    const versionsDir = join(nvmDir, 'versions', 'node');
    if (!existsSync(versionsDir)) return [];

    const versions = readdirSync(versionsDir);
    const match = versions.find((v) => v.startsWith(`v${alias}`));
    if (match) {
      return [join(versionsDir, match, 'bin')];
    }
  } catch {
    // nvm parsing failed, skip
  }

  return [];
}

/**
 * Get FNM multishell bin directories (5 most recent by mtime).
 */
function getFnmPaths(): string[] {
  const home = homedir();
  const multishellDir = join(home, '.local', 'state', 'fnm_multishells');
  const paths: string[] = [];

  // Also check fnm alias dirs
  const fnmDir = join(home, '.local', 'share', 'fnm');
  if (existsSync(fnmDir)) {
    const aliasDir = join(fnmDir, 'aliases');
    if (existsSync(aliasDir)) {
      try {
        for (const alias of readdirSync(aliasDir)) {
          const binDir = join(aliasDir, alias, 'bin');
          if (existsSync(binDir)) paths.push(binDir);
        }
      } catch {
        // skip
      }
    }
  }

  if (!existsSync(multishellDir)) return paths;

  try {
    const entries = readdirSync(multishellDir)
      .map((name) => {
        const full = join(multishellDir, name);
        try {
          return { name: full, mtime: statSync(full).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((e): e is { name: string; mtime: number } => e !== null)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 5);

    for (const entry of entries) {
      const binDir = join(entry.name, 'bin');
      if (existsSync(binDir)) {
        paths.push(binDir);
      }
    }
  } catch {
    // scan failed, skip
  }

  return paths;
}

// These shared command names may still belong to the original Cursor CLI
// or to an unrelated program. Never identify them by filename alone.
export function grokAlias(path: string): string | undefined {
  const name = win32
    .basename(path)
    .toLowerCase()
    .replace(/\.(?:cmd|exe|bat|com)$/, '');
  return name === 'agent' || name === 'cursor-agent' ? name : undefined;
}

function isUnifiedGrok(version: string | null): boolean {
  return /^grok(?: build)?\s+v?\d+\.\d+\.\d+\b.*\[unified\]$/i.test(
    version ?? '',
  );
}

export function grokProtocol(
  path: string,
  version: string | null,
  cursorPreview = false,
): 'grok' | 'legacy-cursor' | null {
  const alias = grokAlias(path);
  if (!alias || isUnifiedGrok(version)) return 'grok';
  if (
    cursorPreview &&
    alias === 'cursor-agent' &&
    /^\d{4}\.\d{2}\.\d{2}-[a-f\d]+$/i.test(version ?? '')
  )
    return 'legacy-cursor';
  return null;
}

// Validate the same identity during preflight and again at dispatch.
export function verifyGrokAlias(binary: string, cursorPreview = false) {
  const alias = grokAlias(binary);
  if (!alias) return 'grok';
  const protocol = grokProtocol(
    binary,
    getBinaryVersion(binary),
    cursorPreview,
  );
  if (!protocol)
    throw new Error(
      `Cannot verify ${alias} as unified Grok Build. Check ${alias} --version or configure grok.`,
    );
  return protocol;
}

/**
 * Get binary version via --version flag.
 */
export function getBinaryVersion(
  binaryPath: string,
  provider = '',
): string | null {
  const env = diagnosticEnv(provider);
  const result = crossSpawn.sync(binaryPath, ['--version'], {
    env,
    timeout: VERSION_TIMEOUT,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf-8',
    shell: false,
    windowsHide: true,
  });

  if (result.error || result.status !== 0) {
    return null;
  }

  const output = String(result.stdout ?? '').trim();
  // Take first line, strip common prefixes
  const firstLine = output.split('\n')[0].trim();
  return firstLine || null;
}

/**
 * Discover a single tool.
 */
export function discoverTool(
  commands: string[],
): DiscoveryResult & { command: string } {
  for (const cmd of commands) {
    const path = findBinary(cmd);
    if (path) {
      const version = getBinaryVersion(path, commands[0]);
      if (commands[0] === 'grok' && !grokProtocol(cmd, version)) continue;
      return { toolId: commands[0], found: true, path, version, command: cmd };
    }
  }
  return {
    toolId: commands[0],
    found: false,
    path: null,
    version: null,
    command: commands[0],
  };
}
