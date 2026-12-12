import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import crossSpawn from 'cross-spawn';
import stripAnsi from 'strip-ansi';
import { resolveAdapter } from '../adapters/index.js';
import { VERSION_TIMEOUT } from '../constants.js';
import type { ToolConfig } from '../types.js';
import { findBinary } from './discovery.js';

function probe(binary: string, args: string[]): string {
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1', CI: 'true' };
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(PATH|PATHEXT|HOME|USER|USERPROFILE|SystemRoot|WINDIR|ComSpec|TMPDIR|TMP|TEMP|LOCALAPPDATA|APPDATA|XDG_CONFIG_HOME)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  const cwd = mkdtempSync(join(tmpdir(), 'counselors-probe-'));
  try {
    const result = crossSpawn.sync(binary, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      timeout: VERSION_TIMEOUT,
      killSignal: 'SIGKILL',
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    // agy writes --help to stderr. Never echo a wrapper's raw diagnostics.
    if (result.error || result.status !== 0)
      throw new Error(
        'CLI capability check failed. Check the executable and its help output.',
      );
    return stripAnsi(`${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// Check the actual invocation's option names. Only constant diagnostic
// subcommands and adapter-controlled Codex feature switches are executed.
export function createMinimalProbe() {
  const cache = new Map<string, string>();
  return (id: string, tool: ToolConfig) => {
    const found = findBinary(tool.binary);
    if (!found) throw new Error('Executable not found.');
    const binary = resolve(found);
    const read = (args: string[]) => {
      const key = JSON.stringify([binary, args]);
      const cached = cache.get(key);
      if (cached !== undefined) return cached;
      const result = probe(binary, args);
      cache.set(key, result);
      return result;
    };
    const adapter = resolveAdapter(id, tool);
    const args = adapter.buildInvocation({
      minimal: true,
      toolId: id,
      binary,
      extraFlags: tool.extraFlags,
      prompt: '',
      promptFilePath: 'prompt.md',
      cwd: '.',
      outputDir: '.',
      timeout: 60,
      readOnlyPolicy: 'bestEffort',
    }).args;
    const prefix = ['exec', 'run', 'chat'].includes(args[0]) ? [args[0]] : [];
    const help = read([...prefix, '--help']);
    const supported = new Set(
      [
        ...help.matchAll(/(?:^|[\s,|])(-{1,2}[a-zA-Z][\w-]*)(?=[\s,=|]|$)/g),
      ].map((m) => m[1]),
    );
    const required = new Set(
      args.filter((arg) => /^--?[a-zA-Z][\w-]*$/.test(arg)),
    );
    const missing = [...required].filter((flag) => !supported.has(flag));
    if (!help.trim() || missing.length)
      throw new Error(
        `Missing CLI options: ${missing.join(', ') || 'no help available'}.`,
      );
    if (adapter.id !== 'codex') return binary;
    const switches = args.flatMap((arg, i) =>
      arg === '--enable' || arg === '--disable' ? [arg, args[i + 1]] : [],
    );
    const features = read([...switches, 'features', 'list']);
    for (let i = 0; i < switches.length; i += 2) {
      const name = switches[i + 1];
      const row = features
        .split(/\r?\n/)
        .find((line) => line.trim().split(/\s+/)[0] === name);
      if (!row || /\bremoved\b/.test(row))
        throw new Error(`Codex does not support feature "${name}".`);
      // Some versions retain the unified execution backend even when the
      // shell tool is disabled. Require the tool itself to be off in all cases.
      if (
        name === 'unified_exec' &&
        switches[i] === '--disable' &&
        switches.some(
          (s, j) => s === '--disable' && switches[j + 1] === 'shell_tool',
        )
      )
        continue;
      const expected = switches[i] === '--enable' ? 'true' : 'false';
      if (row.trim().split(/\s+/).at(-1) !== expected)
        throw new Error(`Codex did not apply the required "${name}" setting.`);
    }
    return binary;
  };
}
