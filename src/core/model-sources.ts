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
import { basename, dirname, join } from 'node:path';
import crossSpawn from 'cross-spawn';
import stripAnsi from 'strip-ansi';
import { z } from 'zod';

const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_MODELS = 4096;
export const modelId = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,255}$/);
export const entry = z.object({
  id: modelId,
  name: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
});
export type Entry = z.infer<typeof entry>;
export type Source = { source: string; entries: Entry[] };

// Catalogs may contain account metadata, model instructions or terminal escapes.
// Only retain bounded, displayable names and exact IDs. Never accept flags.
function rows(items: unknown[]): Entry[] {
  const models = new Map<string, Entry>();
  for (const item of items.slice(0, MAX_MODELS)) {
    const value = typeof item === 'string' ? { id: item } : item;
    if (!value || typeof value !== 'object') continue;
    const row = value as Record<string, unknown>;
    if (row.visibility !== undefined && row.visibility !== 'list') continue;
    if (
      row.hidden === true ||
      row.disabled === true ||
      row.type === 'embedding'
    )
      continue;
    const id = row.slug ?? row.modelKey ?? row.id ?? row.modelId ?? row.model;
    if (
      !modelId.safeParse(id).success ||
      typeof id !== 'string' ||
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

export function parseRows(provider: string, text: string): Entry[] {
  if (['codex', 'amp', 'lmstudio', 'claude'].includes(provider)) {
    const value = JSON.parse(text);
    const items = Array.isArray(value)
      ? value
      : (value?.models ?? value?.catalog?.config?.models);
    if (!Array.isArray(items)) throw new Error('Invalid model list');
    return rows(items);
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
        const [id, digest] = line.trim().split(/\s+/);
        if (/^[a-f0-9]{12,64}$/i.test(digest ?? '')) items.push(id);
        break;
      }
    }
  }
  return rows(items);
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
    if (
      readSync(fd, buffer, 0, stat.size, 0) !== stat.size ||
      fstatSync(fd).size !== stat.size
    )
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
  const mostRecent = readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.json'))
    .map((f) => join(dir, f.name))
    .sort((a, b) => lstatSync(b).mtimeMs - lstatSync(a).mtimeMs)[0];
  if (!mostRecent) throw new Error('Catalog absent');
  return {
    source: 'Claude Code cache',
    entries: parseRows('claude', readCatalogFile(mostRecent)),
  };
}

// Gemini CLI has an interactive /model picker. Read named model constants
// from its installed npm bundle as text, without importing executable code.
export function geminiModels(binary: string): Source {
  const dir = dirname(realpathSync(binary));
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
  if (process.env.OLLAMA_HOST) throw new Error('Remote Ollama host');
  const dir = join(
    process.env.OLLAMA_MODELS || join(homedir(), '.ollama', 'models'),
    'manifests',
    'registry.ollama.ai',
  );
  const ids: string[] = [];
  owners: for (const owner of readdirSync(dir, { withFileTypes: true })) {
    if (!owner.isDirectory()) continue;
    for (const model of readdirSync(join(dir, owner.name), {
      withFileTypes: true,
    })) {
      if (!model.isDirectory()) continue;
      for (const tag of readdirSync(join(dir, owner.name, model.name), {
        withFileTypes: true,
      })) {
        if (tag.isFile())
          ids.push(
            `${owner.name === 'library' ? '' : `${owner.name}/`}${model.name}:${tag.name}`,
          );
        if (ids.length >= MAX_MODELS) break owners;
      }
    }
  }
  return { source: 'Ollama manifests', entries: rows(ids) };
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
  ollama: ['OLLAMA_HOST', 'OLLAMA_MODELS'],
  lmstudio: ['LMSTUDIO_HOME'],
};

function listModels(provider: string, binary: string): Promise<string> {
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1' };
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(PATH|PATHEXT|HOME|USER|LANG|USERPROFILE|SystemRoot|WINDIR|ComSpec|TMPDIR|TMP|TEMP|LOCALAPPDATA|APPDATA|XDG_(CONFIG|DATA|CACHE|STATE)_HOME|HTTPS?_PROXY|NO_PROXY)$/i.test(
        key,
      ) ||
      providerEnv[provider]?.includes(key)
    )
      env[key] = value;
  }
  return new Promise((resolve, reject) => {
    const child = crossSpawn(binary, commands[provider], {
      env,
      cwd: homedir(),
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    const stop = () => {
      clearTimeout(timer);
      child.kill('SIGKILL');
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
): Promise<Source> {
  if (provider === 'claude') return claudeModels();
  if (provider === 'gemini' && binary) return geminiModels(binary);
  try {
    if (!binary || !Object.hasOwn(commands, provider))
      throw new Error('CLI unavailable');
    const stdout = await listModels(provider, binary);
    const entries = parseRows(provider, stdout);
    if (
      entries.length === 0 &&
      !(
        provider === 'ollama' &&
        /^NAME[ \t]+ID[ \t]+SIZE[ \t]+MODIFIED$/.test(stdout.trim())
      ) &&
      !(provider === 'lmstudio' && /^\s*\[\s*\]\s*$/.test(stdout))
    )
      throw new Error('No model rows');
    return { source: 'CLI', entries };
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
    if (provider === 'ollama' && binary) return ollamaFiles();
    throw new Error('Model discovery unavailable');
  }
}
