import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { isBuiltInTool, resolveAdapter } from '../adapters/index.js';
import { checkReportNames, RUN_MARKER } from '../constants.js';
import {
  defaultToolIds,
  loadConfig,
  loadProjectConfig,
  mergeConfigs,
} from '../core/config.js';
import { type ContextOptions, reviewContext } from '../core/context.js';
import { safeWriteFile } from '../core/fs-utils.js';
import {
  buildPrompt,
  generateSlug,
  generateSlugFromFile,
  resolveOutputDir,
} from '../core/prompt-builder.js';
import type { BranchDiff, Config, ReadOnlyLevel } from '../types.js';
import { error } from '../ui/logger.js';
import { selectRunTools } from '../ui/prompts.js';

// ── Duplicate tool expansion ──

/**
 * Handle repeated tool IDs (e.g. `--tools claude,claude,claude`).
 * First occurrence keeps its original ID. Subsequent occurrences get
 * suffixed clones (`claude__2`, `claude__3`) with duplicated config entries.
 */
export function expandDuplicateToolIds(
  toolIds: string[],
  config: Config,
): { toolIds: string[]; config: Config } {
  const used = new Set(Object.keys(config.tools));
  const nextSuffix: Record<string, number> = Object.create(null);
  let expandedTools: Config['tools'] | null = null;

  const expanded: string[] = [];
  for (const id of toolIds) {
    const next = nextSuffix[id] ?? 1;
    if (next === 1) {
      nextSuffix[id] = 2;
      expanded.push(id);
      continue;
    }

    let suffix = next;
    let candidate = `${id}__${suffix}`;
    while (used.has(candidate)) {
      suffix++;
      candidate = `${id}__${suffix}`;
    }
    nextSuffix[id] = suffix + 1;

    if (!expandedTools) expandedTools = { ...config.tools };

    const baseConfig = config.tools[id];
    // Base tool existence is validated earlier; this is a defensive fallback.
    if (baseConfig) {
      const needsAdapter =
        !baseConfig.custom && !baseConfig.adapter && isBuiltInTool(id);
      expandedTools[candidate] = needsAdapter
        ? { ...baseConfig, adapter: id }
        : baseConfig;
    }

    used.add(candidate);
    expanded.push(candidate);
  }

  if (!expandedTools) return { toolIds, config };
  return { toolIds: expanded, config: { ...config, tools: expandedTools } };
}

// ── Tool resolution ──

export interface ToolOpts {
  distinctProfiles?: boolean;
  synthesize?: string;
  tools?: string;
  group?: string;
  dryRun?: boolean;
}

export interface ResolvedTools {
  toolIds: string[];
  config: Config;
}

export async function resolveTools(
  opts: ToolOpts,
  cwd: string,
): Promise<ResolvedTools | null> {
  const globalConfig = loadConfig();
  const projectConfig = loadProjectConfig(cwd);
  let config = mergeConfigs(globalConfig, projectConfig);

  const selection = (name: 'tools' | 'group') => {
    const value = opts[name];
    if (value === undefined) return [];
    const items = value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    if (!items.length)
      throw new Error(`Empty --${name} selection. Specify at least one ID.`);
    return items;
  };
  const groupNames = selection('group');
  const explicitToolIds = selection('tools');
  const explicitSelection =
    opts.tools !== undefined || opts.group !== undefined;

  const groupToolIds: string[] = [];
  if (groupNames.length > 0) {
    const selected = new Map<string, number>();
    for (const groupName of groupNames) {
      const ids = config.groups[groupName];
      if (!Object.hasOwn(config.groups, groupName) || !ids) {
        error(
          `Group "${groupName}" is not configured. Run "counselors groups list".`,
        );
        process.exitCode = 1;
        return null;
      }

      // Preserve the largest multiplicity within any group, in either order.
      const counts = new Map<string, number>();
      for (const id of ids) {
        if (!Object.hasOwn(config.tools, id)) {
          error(
            `Group "${groupName}" references tool "${id}", but it is not configured.`,
          );
          process.exitCode = 1;
          return null;
        }
        const count = (counts.get(id) ?? 0) + 1;
        counts.set(id, count);
        if (count > (selected.get(id) ?? 0)) {
          groupToolIds.push(id);
          selected.set(id, count);
        }
      }
    }
  }

  let toolIds: string[];
  if (explicitSelection) {
    // Dedup tools that appear in both --group and --tools to avoid running twice.
    // Preserve intentional duplicates within --tools (handled by expandDuplicateToolIds).
    const groupSet = new Set(groupToolIds);
    const dedupedExplicit = explicitToolIds.filter(
      (id) => !groupSet.delete(id),
    );
    toolIds = [...groupToolIds, ...dedupedExplicit];
  } else {
    toolIds = defaultToolIds(config);
  }

  if (toolIds.length === 0) {
    if (Object.keys(config.tools).length === 0) {
      error('No tools configured. Run "counselors init" first.');
    } else {
      error('No tools selected.');
    }
    process.exitCode = 1;
    return null;
  }

  // Validate all tools exist in config
  for (const id of toolIds) {
    if (!Object.hasOwn(config.tools, id)) {
      error(`Tool "${id}" not configured. Run "counselors tools add ${id}".`);
      process.exitCode = 1;
      return null;
    }
  }

  // Interactive tool selection when no --tools flag and TTY
  if (
    !explicitSelection &&
    !opts.dryRun &&
    process.stderr.isTTY &&
    toolIds.length > 1
  ) {
    const selected = await selectRunTools(toolIds);
    if (selected.length === 0) {
      error('No tools selected.');
      process.exitCode = 1;
      return null;
    }
    toolIds = selected;
  }

  // Only accept explicitly saved profiles, never synthetic duplicate IDs.
  if (
    opts.synthesize !== undefined &&
    !Object.hasOwn(config.tools, opts.synthesize)
  )
    throw new Error('Choose a configured profile for --synthesize.');
  if (opts.distinctProfiles && new Set(toolIds).size !== toolIds.length)
    throw new Error('Council members must be distinct profiles.');
  // Expand duplicates (e.g. --tools claude,claude,claude)
  const expanded = expandDuplicateToolIds(toolIds, config);
  toolIds = expanded.toolIds;
  checkReportNames(toolIds);
  config = expanded.config;

  return { toolIds, config };
}

// ── Read-only policy resolution ──

/**
 * Map CLI flag values (strict / best-effort / off) to internal
 * ReadOnlyLevel values (enforced / bestEffort / none), falling
 * back to the config default when no flag is provided.
 */
const READ_ONLY_MAP: [cli: string, internal: ReadOnlyLevel][] = [
  ['strict', 'enforced'],
  ['best-effort', 'bestEffort'],
  ['off', 'none'],
];
const cliToInternal = new Map(READ_ONLY_MAP.map(([c, i]) => [c, i]));
const internalToCli = new Map(READ_ONLY_MAP.map(([c, i]) => [i, c]));

export function resolveReadOnlyPolicy(
  readOnlyInput: string | undefined,
  config: Config,
  minimal = false,
): ReadOnlyLevel | null {
  const input =
    readOnlyInput ??
    internalToCli.get(config.defaults.readOnly) ??
    'best-effort';
  const policy = cliToInternal.get(input);
  if (!policy) {
    error(
      `Invalid --read-only value "${input}". Must be: strict, best-effort, or off.`,
    );
    process.exitCode = 1;
    return null;
  }
  if (minimal && policy === 'none') {
    if (readOnlyInput === 'off')
      throw new Error('Minimal mode requires read-only dispatch.');
    return 'bestEffort';
  }
  return policy;
}

// ── Prompt resolution ──

export interface PromptOpts extends ContextOptions {
  minimal?: boolean;
  file?: string;
  enrichStdinPrompt?: boolean;
}

export interface ResolvedPrompt {
  branchDiff?: BranchDiff;
  promptContent: string;
  promptSource: 'inline' | 'file' | 'stdin';
  slug: string;
}

export async function resolvePrompt(
  promptArg: string | undefined,
  opts: PromptOpts,
  cwd: string,
  config: Config,
): Promise<ResolvedPrompt | null> {
  const { text: context, branchDiff } = reviewContext(
    cwd,
    opts,
    config.defaults.maxContextKb,
  );
  if (opts.file) {
    const filePath = resolve(cwd, opts.file);
    let promptContent: string;
    try {
      promptContent = readFileSync(filePath, 'utf-8');
    } catch {
      error(`Cannot read prompt file: ${filePath}`);
      process.exitCode = 1;
      return null;
    }
    if (context) promptContent = `${promptContent}\n\n${context}`;
    return {
      branchDiff,
      promptContent,
      promptSource: 'file',
      slug: generateSlugFromFile(filePath),
    };
  }

  if (promptArg) {
    return {
      branchDiff,
      promptContent: opts.minimal
        ? context
          ? `${promptArg}\n\n${context}`
          : promptArg
        : buildPrompt(promptArg, context),
      promptSource: 'inline',
      slug: generateSlug(promptArg),
    };
  }

  // Check stdin
  if (process.stdin.isTTY) {
    error(
      'No prompt provided. Pass as argument, use -f <file>, or pipe via stdin.',
    );
    process.exitCode = 1;
    return null;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const stdinContent = Buffer.concat(chunks).toString('utf-8').trim();
  if (!stdinContent) {
    error('Empty prompt from stdin.');
    process.exitCode = 1;
    return null;
  }

  const enrichStdinPrompt = opts.enrichStdinPrompt ?? !opts.minimal;
  return {
    branchDiff,
    promptContent: enrichStdinPrompt
      ? buildPrompt(stdinContent, context)
      : context
        ? `${stdinContent}\n\n${context}`
        : stdinContent,
    promptSource: 'stdin',
    slug: generateSlug(stdinContent),
  };
}

// ── Output directory creation ──

export interface OutputDirResult {
  outputDir: string;
  promptFilePath: string;
}

function claimOutputDir(dir: string) {
  writeFileSync(resolve(dir, '.counselors-claimed'), '', {
    flag: 'wx',
    mode: 0o600,
  });
}

export function createOutputDir(
  opts: {
    prepareOnly?: boolean;
    file?: string;
    outputDir?: string;
    context?: string;
    diff?: string;
    synthesize?: string;
  },
  slug: string,
  promptContent: string,
  cwd: string,
  config: Config,
): OutputDirResult {
  const baseDir = opts.outputDir || config.defaults.outputDir;

  // A combined prompt needs its own file, even when the input already
  // lives in a run directory. Never append context to the source file.
  if (opts.file && !opts.context && !opts.diff) {
    const absFile = resolve(cwd, opts.file);
    const fileDir = dirname(absFile);
    const resolvedBase = resolve(cwd, baseDir);

    // Only a fresh prompt directory may be reused. A different input file
    // must never share reports with a stale prompt.md or a previous run.
    if (
      fileDir.startsWith(resolvedBase + sep) &&
      fileDir !== resolvedBase &&
      basename(absFile) === 'prompt.md' &&
      lstatSync(fileDir).isDirectory() &&
      lstatSync(absFile).isFile() &&
      readdirSync(fileDir).every(
        (name) => name === 'prompt.md' || name === RUN_MARKER,
      ) &&
      readFileSync(absFile, 'utf8') === promptContent
    ) {
      try {
        // Claim before dispatch. A second process may have seen the same empty
        // directory. Leave this marker in place even after an interrupted run.
        if (!opts.prepareOnly) claimOutputDir(fileDir);
        return { outputDir: fileDir, promptFilePath: absFile };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  }

  const outputDir = resolveOutputDir(baseDir, slug);
  const promptFilePath = resolve(outputDir, 'prompt.md');
  if (!opts.prepareOnly) claimOutputDir(outputDir);
  safeWriteFile(promptFilePath, promptContent);
  return { outputDir, promptFilePath };
}

// ── Dry-run invocation builder ──

export function buildDryRunInvocations(
  config: Config,
  toolIds: string[],
  promptContent: string,
  outputDir: string,
  readOnlyPolicy: ReadOnlyLevel,
  cwd: string,
  minimal = false,
) {
  if (minimal) cwd = '<isolated-workspace>';
  const promptFilePath = minimal
    ? '<isolated-workspace>/prompt.md'
    : resolve(outputDir, 'prompt.md');
  return toolIds.map((id) => {
    const toolConfig = config.tools[id];
    const adapter = resolveAdapter(id, toolConfig);
    const inv = adapter.buildInvocation({
      ...(minimal && { minimal: true }),
      prompt: promptContent,
      promptFilePath,
      toolId: id,
      outputDir,
      readOnlyPolicy,
      timeout: config.defaults.timeout,
      cwd,
      binary: toolConfig.binary,
      extraFlags: toolConfig.extraFlags,
    });
    return {
      toolId: id,
      cmd: inv.cmd,
      args: inv.args,
    };
  });
}

// ── Prompt label helper ──

export function getPromptLabel(
  promptArg: string | undefined,
  file: string | undefined,
): string {
  return promptArg || (file ? `file:${basename(file)}` : 'stdin');
}
