import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { CONFIG_DIR, sanitizeId } from '../constants.js';
import type { ToolAdapter, ToolConfig } from '../types.js';
import { warn } from '../ui/logger.js';
import { discoverTool, findBinary } from './discovery.js';
import { safeWriteFile } from './fs-utils.js';
import {
  type Entry,
  entry,
  MAX_MODELS,
  modelId,
  parseRows,
  readCatalogFile,
  readModels,
} from './model-sources.js';
import { localOllamaHost } from './ollama.js';

type Preset = ToolAdapter['models'][number];
type Provider = Pick<ToolAdapter, 'id' | 'models' | 'commands'>;
type Options = { refresh?: boolean; offline?: boolean; changes?: boolean };
export const localProviders: Provider[] = [
  { id: 'ollama', commands: ['ollama'], models: [] },
  { id: 'lmstudio', commands: ['lms'], models: [] },
];

export function localFlags(provider: string, id: string): string[] {
  return provider === 'ollama'
    ? ['run', id]
    : [
        'chat',
        id,
        '--dont-fetch-catalog',
        '-p',
        'Respond to the supplied prompt.',
      ];
}

// Only the exact native layouts created by tools add-local qualify for
// their account directory. A profile name alone grants no provider access.
export function nativeProvider(tool: ToolConfig) {
  if (!tool.stdin || !tool.inlinePriorOutputs || tool.readOnly.flags?.length)
    return;
  const binary = basename(tool.binary)
    .replace(/\.(cmd|exe|bat|com)$/i, '')
    .toLowerCase();
  if (binary !== 'ollama' && binary !== 'lms') return;
  const provider = binary === 'ollama' ? 'ollama' : 'lmstudio';
  const flags = tool.extraFlags ?? [];
  if (!modelId.safeParse(flags[1]).success) return;
  const expected = localFlags(provider, flags[1]);
  if (
    expected.length === flags.length &&
    expected.every((flag, i) => flag === flags[i])
  )
    return provider;
}

function preset(provider: string, { id, name }: Entry): Preset {
  const local = provider === 'ollama' || provider === 'lmstudio';
  const flag = provider === 'codex' || provider === 'gemini' ? '-m' : '--model';
  return {
    id,
    name,
    ...(sanitizeId(id) === id
      ? {}
      : { compoundId: `${provider}-${sanitizeId(id)}` }),
    extraFlags: local ? localFlags(provider, id) : [flag, id],
  };
}

export function parseModelCatalog(provider: string, text: string): Preset[] {
  return parseRows(provider, text).map((row) => preset(provider, row));
}

// Keep stable aliases and intentional mode presets. An authoritative list
// replaces dated built-ins, so a provider can also retire a model.
function choices(adapter: Provider, items: Entry[]): Preset[] {
  const { id, models } = adapter;
  const visible = new Map(items.map((row) => [row.id, preset(id, row)]));
  const keep = models.filter(
    (m) =>
      m.id === 'default' ||
      (id === 'claude' &&
        ['opus', 'fable', 'sonnet', 'haiku'].includes(m.id)) ||
      (id === 'amp' && ['smart', 'deep'].includes(m.id)),
  );
  for (const m of keep) visible.delete(m.id);
  for (const model of models) {
    // Named constants in a CLI bundle are partial hints, not a list of entitlements.
    if (id === 'gemini' && !visible.has(model.id)) visible.set(model.id, model);
    const found = visible.get(model.id);
    if (found && model.recommended) found.recommended = true;
  }
  return [...keep, ...visible.values()];
}

const schema = z.object({
  version: z.literal(1),
  provider: z.string(),
  ollamaHost: z.string().optional(),
  checkedAt: z.number().int().positive(),
  source: z.enum([
    'CLI',
    'Claude Code cache',
    'Gemini CLI bundle',
    'Ollama manifests',
    'Codex cache',
  ]),
  entries: z.array(entry).max(MAX_MODELS),
});
const TTL = 6 * 60 * 60 * 1000;
const cacheDir = join(CONFIG_DIR, 'model-cache');
function readCache(file: string, provider: string) {
  try {
    const data = schema.parse(JSON.parse(readCatalogFile(file)));
    if (
      data.provider === provider &&
      (provider !== 'ollama' ||
        data.ollamaHost === (localOllamaHost() ?? 'default')) &&
      data.checkedAt <= Date.now() &&
      (data.entries.length || localProviders.some((p) => p.id === provider))
    )
      return data;
  } catch {
    /* Missing, corrupt or incompatible cache. */
  }
}

type Snapshot = z.infer<typeof schema>;
type CatalogChanges = {
  status: 'baseline' | 'compared' | 'source-changed' | 'unavailable';
  previousCheckedAt: string | null;
  added: string[];
  removed: string[];
  saved: boolean;
};

function catalogChanges(
  previous: Snapshot | undefined,
  current?: Snapshot,
  saved = false,
): CatalogChanges {
  const previousCheckedAt = previous
    ? new Date(previous.checkedAt).toISOString()
    : null;
  const empty = { previousCheckedAt, saved, added: [], removed: [] };
  if (!current) return { ...empty, status: 'unavailable' };
  if (!previous) return { ...empty, status: 'baseline' };
  // Switching between a CLI and a provider cache can change the scope.
  // Only compare successful snapshots of the same source and endpoint.
  if (previous.source !== current.source)
    return { ...empty, status: 'source-changed' };
  const before = new Set(previous.entries.map((m) => m.id));
  const after = new Set(current.entries.map((m) => m.id));
  return {
    status: 'compared',
    previousCheckedAt,
    saved,
    added: [...after].filter((id) => !before.has(id)).sort(),
    removed: [...before].filter((id) => !after.has(id)).sort(),
  };
}

export interface Catalog {
  changes?: CatalogChanges;
  models: Preset[];
  source: string;
  status: 'updated' | 'cached' | 'stale' | 'fallback' | 'unavailable';
  checkedAt: string | null;
}

// Listing and setup update snapshots. Diagnostics read provider metadata
// separately, and ordinary dispatch never refreshes models.
export async function loadCatalog(
  adapter: Provider,
  opts: Options = {},
  binary?: string | null,
): Promise<Catalog> {
  const provider = adapter.id;
  if (!/^[a-z]+$/.test(provider)) throw new Error('Invalid provider');
  const file = join(cacheDir, `${provider}.json`);
  const cache = readCache(file, provider);
  const local = localProviders.some((p) => p.id === provider);
  const fresh = cache && Date.now() - cache.checkedAt < TTL;
  const attempt =
    !opts.offline && (opts.refresh || opts.changes || local || !fresh);
  if (attempt) {
    try {
      if (binary === undefined)
        binary =
          adapter.commands.length > 1
            ? discoverTool(adapter.commands).path
            : findBinary(adapter.commands[0]);
      const result = await readModels(provider, binary);
      if (!local && !result.entries.length) throw new Error('No models');
      const checkedAt = Date.now();
      const data = schema.parse({
        ...result,
        version: 1,
        checkedAt,
        provider,
        ...(provider === 'ollama'
          ? { ollamaHost: localOllamaHost() ?? 'default' }
          : {}),
      });
      let saved = false;
      try {
        mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
        safeWriteFile(file, JSON.stringify(data), { mode: 0o600 });
        saved = true;
      } catch {
        /* A read-only config directory still allows live discovery. */
      }
      return {
        ...(opts.changes
          ? { changes: catalogChanges(cache, data, saved) }
          : {}),
        status: 'updated',
        source: data.source,
        checkedAt: new Date(checkedAt).toISOString(),
        models: choices(adapter, data.entries),
      };
    } catch {
      /* Do not expose raw CLI stderr or discard a working cache. */
    }
  }
  const changes = opts.changes ? { changes: catalogChanges(cache) } : {};
  if (cache)
    return {
      ...changes,
      status: fresh && !attempt ? 'cached' : 'stale',
      source: cache.source,
      checkedAt: new Date(cache.checkedAt).toISOString(),
      models: choices(adapter, cache.entries),
    };
  return {
    ...changes,
    models: adapter.models,
    source: adapter.models.length ? 'built-in' : 'none',
    status: adapter.models.length ? 'fallback' : 'unavailable',
    checkedAt: null,
  };
}

export async function setupModels(adapter: ToolAdapter, binary: string | null) {
  const catalog = await loadCatalog(adapter, {}, binary);
  if (catalog.status === 'stale')
    warn(
      `Could not refresh ${adapter.id}. Showing results from ${catalog.checkedAt}.`,
    );
  if (catalog.status === 'fallback')
    warn(`Could not read the ${adapter.id} catalog. Showing built-in presets.`);
  return catalog.models;
}
