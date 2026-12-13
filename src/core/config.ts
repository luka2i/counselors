import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import {
  CONFIG_FILE,
  CONFIG_FILE_MODE,
  checkReportNames,
  sanitizeId,
} from '../constants.js';
import {
  type Config,
  ConfigSchema,
  type CouncilRoles,
  type ReadOnlyLevel,
  type ToolConfig,
} from '../types.js';
import { safeWriteFile } from './fs-utils.js';

/** Strictness ranking: higher = stricter. */
const READ_ONLY_STRICTNESS: Record<ReadOnlyLevel, number> = {
  none: 0,
  bestEffort: 1,
  enforced: 2,
};

/** Return the stricter of two read-only levels. */
export function stricterReadOnly(
  a: ReadOnlyLevel,
  b: ReadOnlyLevel,
): ReadOnlyLevel {
  return READ_ONLY_STRICTNESS[a] >= READ_ONLY_STRICTNESS[b] ? a : b;
}

const DEFAULT_CONFIG: Config = {
  version: 1,
  defaults: {
    timeout: 900,
    outputDir: './agents/counselors',
    readOnly: 'bestEffort',
    maxContextKb: 50,
    maxParallel: 4,
  },
  tools: {},
  groups: {},
};

export function loadConfig(globalPath?: string): Config {
  const path = globalPath ?? CONFIG_FILE;
  if (!existsSync(path)) return { ...DEFAULT_CONFIG };

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (e) {
    throw new Error(
      `Invalid JSON in ${path}: ${e instanceof Error ? e.message : e}`,
    );
  }
  return ConfigSchema.parse(raw);
}

/** Schema for project config — only defaults are allowed, not tools.
 *  Uses .optional() (not .default()) so missing fields stay absent
 *  and don't clobber global config during merge. */
const ProjectConfigSchema = z.object({
  defaults: z
    .object({
      timeout: z.number().optional(),
      outputDir: z.string().optional(),
      readOnly: z.enum(['enforced', 'bestEffort', 'none']).optional(),
      maxContextKb: z.number().optional(),
      maxParallel: z.number().optional(),
    })
    .optional(),
});

type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export function loadProjectConfig(cwd: string): ProjectConfig | null {
  const path = resolve(cwd, '.counselors.json');
  if (!existsSync(path)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (e) {
    throw new Error(
      `Invalid JSON in ${path}: ${e instanceof Error ? e.message : e}`,
    );
  }
  return ProjectConfigSchema.parse(raw);
}

export function mergeConfigs(
  global: Config,
  project: ProjectConfig | null,
  cliFlags?: Partial<Config['defaults']>,
): Config {
  const merged: Config = {
    version: 1,
    defaults: { ...global.defaults },
    tools: { ...global.tools },
    groups: { ...global.groups },
    ...(global.councils && { councils: global.councils }),
  };

  if (project) {
    if (project.defaults) {
      merged.defaults = { ...merged.defaults, ...project.defaults };
      // Project configs cannot weaken the global read-only policy.
      // Clamp to the stricter of global vs project.
      merged.defaults.readOnly = stricterReadOnly(
        global.defaults.readOnly,
        merged.defaults.readOnly,
      );
    }
    // Project configs can only override defaults, never inject tools.
  }

  if (cliFlags) {
    merged.defaults = { ...merged.defaults, ...cliFlags };
  }

  return merged;
}

export function saveConfig(config: Config, path?: string): void {
  const filePath = path ?? CONFIG_FILE;
  mkdirSync(dirname(filePath), { recursive: true });
  safeWriteFile(filePath, `${JSON.stringify(config, null, 2)}\n`, {
    mode: CONFIG_FILE_MODE,
  });
}

// Permit repairing one legacy name even if other old profiles still conflict.
function checkProfileName(config: Config, id: string, replacing: string) {
  const name = sanitizeId(id).toLowerCase();
  const collisions = Object.keys(config.tools).filter(
    (existing) =>
      existing !== replacing && sanitizeId(existing).toLowerCase() === name,
  );
  checkReportNames([id, ...collisions]);
}

export function addToolToConfig(
  config: Config,
  id: string,
  tool: ToolConfig,
): Config {
  checkProfileName(config, id, id);
  return {
    ...config,
    tools: { ...config.tools, [id]: tool },
  };
}

export function defaultToolIds(config: Config): string[] {
  return Object.keys(config.tools).filter((id) => !config.tools[id].optIn);
}

// Group membership and council roles live separately so ordinary runs
// keep the original string[] format. Only user config may name recipients.
function updateRoles(
  config: Config,
  rename: (id: string) => string | undefined,
): Config {
  if (!config.councils) return config;
  const councils: Record<string, CouncilRoles> = Object.create(null);
  for (const [name, roles] of Object.entries(config.councils)) {
    if (!Object.hasOwn(config.groups, name)) continue;
    const chair =
      roles.chair === 'host' || roles.chair === 'none'
        ? roles.chair
        : roles.chair
          ? rename(roles.chair)
          : undefined;
    const answerOnly = roles.answerOnly?.flatMap((id) => rename(id) ?? []);
    if (chair || answerOnly?.length)
      councils[name] = {
        ...(chair && { chair }),
        ...(answerOnly?.length && { answerOnly }),
      };
  }
  return { ...config, councils };
}

export function removeToolFromConfig(config: Config, id: string): Config {
  const tools = { ...config.tools };
  delete tools[id];

  // Remove references from any groups and prune empty groups.
  const groups = Object.fromEntries(
    Object.entries(config.groups)
      .map(([name, toolIds]) => [name, toolIds.filter((t) => t !== id)])
      .filter(([, ids]) => (ids as string[]).length > 0),
  );

  return updateRoles({ ...config, tools, groups }, (t) =>
    t === id ? undefined : t,
  );
}

export function renameToolInConfig(
  config: Config,
  oldId: string,
  newId: string,
): Config {
  const tools = { ...config.tools };
  checkProfileName(config, newId, oldId);
  tools[newId] = tools[oldId];
  delete tools[oldId];

  const groups = Object.fromEntries(
    Object.entries(config.groups).map(([name, toolIds]) => [
      name,
      toolIds.map((t) => (t === oldId ? newId : t)),
    ]),
  );

  if (
    ['host', 'none'].includes(newId) &&
    Object.values(config.councils ?? {}).some(
      (r) => r.chair === oldId && !['host', 'none'].includes(oldId),
    )
  )
    throw new Error(
      'Choose a different name for a chair profile. "host" and "none" are reserved chair modes.',
    );
  return updateRoles({ ...config, tools, groups }, (t) =>
    t === oldId ? newId : t,
  );
}

export function getConfiguredTools(config: Config): string[] {
  return Object.keys(config.tools);
}

export function addGroupToConfig(
  config: Config,
  name: string,
  toolIds: string[],
  roles?: CouncilRoles,
): Config {
  const updated = removeGroupFromConfig(config, name);
  updated.groups = { ...updated.groups, [name]: [...toolIds] };
  if (roles?.chair || roles?.answerOnly?.length)
    updated.councils = { ...updated.councils, [name]: roles };
  return updated;
}

export function removeGroupFromConfig(config: Config, name: string): Config {
  const groups = { ...config.groups };
  delete groups[name];
  const updated = { ...config, groups };
  if (config.councils) {
    updated.councils = { ...config.councils };
    delete updated.councils[name];
  }
  return updated;
}

export function getConfiguredGroups(config: Config): string[] {
  return Object.keys(config.groups);
}
