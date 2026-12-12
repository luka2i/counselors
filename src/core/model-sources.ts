import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import crossSpawn from 'cross-spawn';
import stripAnsi from 'strip-ansi';
import { z } from 'zod';
import { cloudTag, localOllamaHost } from './ollama.js';
import { killProcessGroup } from './process-group.js';

const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_MODELS = 4096;
// An ID may also serve as its own label. Keep both bounds in sync.
export const modelId = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,255}$/);
export const entry = z.object({
  id: modelId,
  name: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
});
export type Entry = z.infer<typeof entry>;
export type Source = { source: string; entries: Entry[]; remoteIds?: string[] };

// Catalogs may contain account metadata, model instructions or terminal escapes.
// Only retain bounded, displayable names and exact IDs. Never accept flags.
function rows(items: unknown[], provider?: string): Entry[] {
  const models = new Map<string, Entry>();
  for (const item of items.slice(0, MAX_MODELS)) {
    const value = typeof item === 'string' ? { id: item } : item;
    if (!value || typeof value !== 'object') continue;
    const row = value as Record<string, unknown>;
    if (
      provider === 'codex' &&
      row.visibility !== undefined &&
      row.visibility !== 'list'
    )
      continue;
    if (
      row.hidden === true ||
      row.disabled === true ||
      row.type === 'embedding'
    )
      continue;
    const primary =
      provider === 'codex'
        ? row.slug
        : provider === 'lmstudio'
          ? row.modelKey
          : row.id;
    const id = [
      primary,
      row.id,
      row.modelId,
      row.model,
      row.slug,
      row.modelKey,
    ].find((key) => typeof key === 'string' && key.trim());
    if (
      typeof id !== 'string' ||
      !modelId.safeParse(id).success ||
      id === 'default'
    )
      continue;
    const label = row.display_name ?? row.displayName ?? row.name;
    const name = typeof label === 'string' ? stripAnsi(label).trim() : id;
    const clean = entry.safeParse({ id, name });
    models.set(id, clean.success ? clean.data : { id, name: id });
  }
  return [...models.values()];
}

export function parseRows(
  provider: string,
  text: string,
  remoteIds: string[] = [],
): Entry[] {
  if (['codex', 'amp', 'lmstudio', 'claude'].includes(provider)) {
    const value = JSON.parse(text);
    const items = Array.isArray(value)
      ? value
      : (value?.models ?? value?.catalog?.config?.models);
    if (!Array.isArray(items)) throw new Error('Invalid model list');
    const entries = rows(items, provider);
    if (
      provider === 'lmstudio' &&
      !entries.length &&
      !items.every((row) => row?.type === 'embedding')
    ) {
      throw new Error('Invalid LM Studio catalog');
    }
    return entries;
  }
  const lines = stripAnsi(text).split(/\r?\n/);
  const items = [];
  for (const line of lines) {
    switch (provider) {
      case 'grok': {
        const match = /^\s*[-*]\s+(\S+)(?:\s+\(default\))?\s*$/.exec(line);
        if (match) items.push(match[1]);
        break;
      }
      case 'antigravity': {
        const fields = line.split('\t');
        if (fields.length === 2) items.push({ id: fields[0], name: fields[1] });
        break;
      }
      case 'opencode':
        if (/^[\w][\w.-]*\/[\w][\w./:@+-]*$/.test(line.trim()))
          items.push(line.trim());
        break;
      case 'ollama': {
        const [id, digest, size] = line.trim().split(/\s+/);
        if (!/^[a-f0-9]{12,64}$/i.test(digest ?? '')) break;
        // Ollama renders a dash instead of a size for remote models,
        // including aliases without the conventional cloud tag.
        if (size === '-' || cloudTag(id)) remoteIds.push(id);
        else if (size && /^\d/.test(size)) items.push(id);
        break;
      }
    }
  }
  return rows(items, provider);
}

export function readCatalogFile(path: string, limit = MAX_BYTES): string {
  if (!lstatSync(path).isFile()) throw new Error('Expected a regular file');
  const fd = openSync(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit)
      throw new Error('Invalid file size');
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const count = readSync(fd, buffer, offset, stat.size - offset, offset);
      if (!count) throw new Error('Incomplete catalog');
      offset += count;
    }
    if (fstatSync(fd).size !== stat.size)
      throw new Error('Catalog changed during read');
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function claudeModels(): Source {
  const dir = join(
    process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    'cache',
    'model-catalog',
  );
  const candidates = readdirSync(dir, { withFileTypes: true }).flatMap(
    (file) => {
      if (
        !file.isFile() ||
        !file.name.endsWith('.json') ||
        file.name.endsWith('.badges.json') ||
        file.name === 'published-floor.json'
      )
        return [];
      const path = join(dir, file.name);
      try {
        return [{ path, time: lstatSync(path).mtimeMs }];
      } catch {
        return [];
      }
    },
  );
  for (const { path } of candidates
    .sort((a, b) => b.time - a.time)
    .slice(0, 16)) {
    try {
      const entries = parseRows('claude', readCatalogFile(path));
      if (entries.length) return { source: 'Claude Code cache', entries };
    } catch {
      // A metadata file or a partial write need not hide the latest usable catalog.
    }
  }
  throw new Error('Catalog absent');
}

// Gemini CLI has an interactive /model picker. Read named model constants
// from its installed npm bundle as text, without importing executable code.
export function geminiModels(binary: string): Source {
  const binDir = dirname(realpathSync(binary));
  const dir =
    process.platform === 'win32' && /\.cmd$/i.test(binary)
      ? join(binDir, 'node_modules', '@google', 'gemini-cli', 'bundle')
      : binDir;
  const root = dirname(dir);
  if (
    basename(dir) !== 'bundle' ||
    JSON.parse(readCatalogFile(join(root, 'package.json'))).name !==
      '@google/gemini-cli'
  )
    throw new Error('Unsupported Gemini installation');
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && /^(?:chunk-[\w-]+|gemini)\.js$/.test(f.name))
    .map((f) => join(dir, f.name));
  let budget = 64 * 1024 * 1024;
  const ids = new Set<string>();
  for (const path of names) {
    const size = lstatSync(path).size;
    if (size > budget || size > 24 * 1024 * 1024) continue;
    budget -= size;
    const text = readCatalogFile(path, size);
    const re =
      /^(?:export )?(?:var|const) ([A-Z0-9_]+_MODEL)\s*=\s*["']((?:gemini|gemma)-[\w.-]+)["']/gm;
    for (const [, key, id] of text.matchAll(re)) {
      if (
        /GEMINI|GEMMA|CCPA/.test(key) &&
        !/embedding|image|tts|audio|computer-use/i.test(id)
      )
        ids.add(id);
    }
  }
  return { source: 'Gemini CLI bundle', entries: rows([...ids]) };
}

function ollamaFiles(): Source {
  const manifests = join(
    process.env.OLLAMA_MODELS || join(homedir(), '.ollama', 'models'),
    'manifests',
  );
  const ids: string[] = [];
  const remoteIds: string[] = [];
  registries: for (const registry of readdirSync(manifests, {
    withFileTypes: true,
  })) {
    if (!registry.isDirectory()) continue;
    const dir = join(manifests, registry.name);
    const prefix =
      registry.name === 'registry.ollama.ai' ? '' : `${registry.name}/`;
    for (const owner of readdirSync(dir, { withFileTypes: true })) {
      if (!owner.isDirectory()) continue;
      for (const model of readdirSync(join(dir, owner.name), {
        withFileTypes: true,
      })) {
        if (!model.isDirectory()) continue;
        for (const tag of readdirSync(join(dir, owner.name, model.name), {
          withFileTypes: true,
        })) {
          if (!tag.isFile()) continue;
          const id = `${prefix}${!prefix && owner.name === 'library' ? '' : `${owner.name}/`}${model.name}:${tag.name}`;
          try {
            const raw = readCatalogFile(
              join(dir, owner.name, model.name, tag.name),
              256 * 1024,
            );
            const manifest = JSON.parse(raw);
            if (cloudTag(id) || manifest?.remote_model || manifest?.remote_host)
              remoteIds.push(id);
            else if (
              Array.isArray(manifest?.layers) &&
              manifest.layers.some(
                (layer: { mediaType?: string; size?: number }) =>
                  layer?.mediaType === 'application/vnd.ollama.image.model' &&
                  (layer.size ?? 0) > 0,
              )
            )
              ids.push(id);
            else if (manifest?.config && Array.isArray(manifest?.layers))
              remoteIds.push(id);
          } catch {
            /* Ignore unreadable or partial manifests. */
          }
          if (ids.length + remoteIds.length >= MAX_MODELS) break registries;
        }
      }
    }
  }
  if (!ids.length && !remoteIds.length)
    throw new Error('No usable Ollama manifests');
  return { source: 'Ollama manifests', entries: rows(ids), remoteIds };
}

const commands: Record<string, string[]> = {
  codex: ['debug', 'models'],
  amp: ['models', '--json'],
  grok: ['models'],
  antigravity: ['models'],
  opencode: ['models', '--pure'],
  ollama: ['list'],
  lmstudio: ['ls', '--llm', '--json'],
};

// Model probes only receive the credentials for their own provider.
const providerEnv: Record<string, string[]> = {
  codex: ['CODEX_HOME', 'OPENAI_API_KEY', 'OPENAI_ORG_ID'],
  amp: ['AMP_API_KEY'],
  grok: ['XAI_API_KEY'],
  ollama: ['OLLAMA_MODELS'],
  lmstudio: ['LMSTUDIO_HOME'],
};

function listModels(
  provider: string,
  binary: string,
  ollamaHost?: string,
): Promise<string> {
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1' };
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(PATH|PATHEXT|HOME|USER|LANG|USERPROFILE|SystemRoot|WINDIR|ComSpec|TMPDIR|TMP|TEMP|LOCALAPPDATA|APPDATA|XDG_(CONFIG|DATA|CACHE|STATE)_HOME|HTTPS?_PROXY|NO_PROXY)$/i.test(
        key,
      ) ||
      providerEnv[provider]?.includes(
        process.platform === 'win32' ? key.toUpperCase() : key,
      )
    )
      env[key] = value;
  }
  if (ollamaHost) env.OLLAMA_HOST = ollamaHost;
  // Stage-two discovery may find a launcher and its runtime outside PATH.
  if (isAbsolute(binary)) {
    const key =
      Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
    const dir = dirname(binary);
    if (!env[key]?.split(delimiter).includes(dir))
      env[key] = env[key] ? `${env[key]}${delimiter}${dir}` : dir;
  }
  return new Promise((resolve, reject) => {
    const child = crossSpawn(binary, commands[provider], {
      env,
      cwd: homedir(),
      windowsHide: true,
      detached: process.platform !== 'win32',
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    const stop = () => {
      clearTimeout(timer);
      killProcessGroup(child, 'SIGKILL');
      child.stdout?.destroy();
      reject(new Error('Catalog probe exceeded its limits'));
    };
    const timer = setTimeout(stop, 8000);
    child.stdout?.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) return stop();
      chunks.push(chunk);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error('Model command failed'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

export async function readModels(
  provider: string,
  binary: string | null,
  // A saved local profile uses its own server, even when the shell has
  // since switched to a different OLLAMA_HOST.
  profile?: { ollamaHost?: string },
): Promise<Source> {
  const ollamaHost =
    provider === 'ollama'
      ? localOllamaHost(
          profile ? (profile.ollamaHost ?? '') : process.env.OLLAMA_HOST,
        )
      : undefined;
  if (provider === 'claude') return claudeModels();
  if (provider === 'gemini' && binary) return geminiModels(binary);
  try {
    if (!binary || !Object.hasOwn(commands, provider))
      throw new Error('CLI unavailable');
    const stdout = await listModels(provider, binary, ollamaHost);
    const remoteIds: string[] = [];
    const entries = parseRows(provider, stdout, remoteIds);
    if (
      entries.length === 0 &&
      remoteIds.length === 0 &&
      !(
        provider === 'ollama' &&
        /^NAME[ \t]+ID[ \t]+SIZE[ \t]+MODIFIED$/.test(stdout.trim())
      ) &&
      provider !== 'lmstudio'
    )
      throw new Error('No model rows');
    return { source: 'CLI', entries, remoteIds };
  } catch {
    if (provider === 'codex') {
      const path = join(
        process.env.CODEX_HOME || join(homedir(), '.codex'),
        'models_cache.json',
      );
      return {
        source: 'Codex cache',
        entries: parseRows(provider, readCatalogFile(path)),
      };
    }
    if (provider === 'ollama' && binary && !ollamaHost) return ollamaFiles();
    throw new Error('Model discovery unavailable');
  }
}
