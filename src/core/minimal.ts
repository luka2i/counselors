import { basename } from 'node:path';
import type { Command } from 'commander';
import {
  isBuiltInTool,
  profileAdapter,
  resolveAdapter,
} from '../adapters/index.js';
import type { Config, MinimalPlan, ToolConfig } from '../types.js';
import { warn } from '../ui/logger.js';
import { createMinimalProbe } from './cli-compatibility.js';
import { localFlags } from './model-catalog.js';
import { modelId } from './model-sources.js';

export interface MinimalOptions {
  minimal?: boolean;
  minimalStrict?: boolean;
}

export function minimalFlags(cmd: Command) {
  return cmd
    .option(
      '--minimal',
      'Use an isolated text prompt and suppress skills and plugins where supported',
    )
    .option(
      '--minimal-strict',
      'Apply --minimal and stop before dispatch if any profile has partial support',
    );
}

const limitations: Record<string, string | null> = {
  codex: null,
  claude: null,
  grok: 'Grok user skills and plugins can still load.',
  antigravity:
    'Antigravity disables slash expansion but may still discover global skills and plugins.',
  gemini:
    'Gemini may ignore workspace skill settings in an untrusted directory.',
  opencode:
    'OpenCode disables external plugins and denies tools but may discover skill metadata.',
  amp: 'Amp can still load native skills and global plugins.',
};

export function minimalLimitation(id: string, tool: ToolConfig) {
  return limitations[profileAdapter(id, tool)];
}

function nativeChat(tool: ToolConfig) {
  if (!tool.stdin || !tool.inlinePriorOutputs || tool.readOnly.flags?.length)
    return false;
  const binary = basename(tool.binary)
    .replace(/\.(cmd|exe|bat|com)$/i, '')
    .toLowerCase();
  const flags = tool.extraFlags ?? [];
  if (!modelId.safeParse(flags[1]).success) return false;
  if (binary !== 'ollama' && binary !== 'lms') return false;
  const expected = localFlags(
    binary === 'ollama' ? 'ollama' : 'lmstudio',
    flags[1],
  );
  return (
    expected.length === flags.length &&
    expected.every((flag, i) => flag === flags[i])
  );
}

// User-defined plugin paths, session resumes or config overrides must
// never re-enable customizations behind a minimal plan.
function validateFlags(id: string, adapter: string, flags: string[]) {
  const allowed: Record<string, string[]> = {
    claude: ['--model', '--effort'],
    codex: ['-m', '--model'],
    grok: ['--model', '-m', '--effort', '--reasoning-effort'],
    antigravity: ['--model', '--effort'],
    gemini: ['--model', '-m'],
    amp: ['--model', '--mode', '-m'],
    opencode: ['--model', '-m', '--variant'],
  };
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    if (
      adapter === 'codex' &&
      (flag === '--oss' || flag === '--ignore-user-config')
    )
      continue;
    const value = flags[++i];
    if (value && adapter === 'codex') {
      if (
        flag === '-c' &&
        /^model_reasoning_effort=(minimal|low|medium|high|xhigh|none)$/.test(
          value,
        )
      )
        continue;
      if (
        flag === '--local-provider' &&
        ['ollama', 'lmstudio'].includes(value) &&
        flags.includes('--oss')
      )
        continue;
    }
    if (
      !allowed[adapter]?.includes(flag) ||
      !value ||
      !/^[\w][\w./:@+-]*(?:\[\w+=[\w.-]+(?:,\w+=[\w.-]+)*\])?$/.test(value)
    )
      throw new Error(
        `Minimal mode cannot use the extra flags for "${id}". Use a profile with only model and effort settings.`,
      );
  }
}

export function planMinimal(
  config: Config,
  ids: (string | undefined)[],
  opts: MinimalOptions,
): MinimalPlan | undefined {
  if (!opts.minimal && !opts.minimalStrict) return;
  const partial: string[] = [];
  const notices: string[] = [];
  for (const id of new Set(ids)) {
    if (id === undefined) continue;
    if (!Object.hasOwn(config.tools, id))
      throw new Error(`Unknown profile for --minimal "${id}".`);
    const tool = config.tools[id];
    const adapter = resolveAdapter(id, tool);
    const name = profileAdapter(id, tool);
    if (!isBuiltInTool(name) || !Object.hasOwn(limitations, name)) {
      if (nativeChat(tool)) continue;
      throw new Error(
        `Minimal mode does not support custom or legacy profile "${id}".`,
      );
    }
    validateFlags(id, name, tool.extraFlags ?? []);
    adapter.validateRestrictedFlags?.(tool.extraFlags ?? []);
    const limitation = minimalLimitation(id, tool);
    if (limitation) {
      partial.push(id);
      notices.push(`${id}: ${limitation}`);
    }
  }
  if (opts.minimalStrict && partial.length)
    throw new Error(
      `--minimal-strict stopped before dispatch. ${notices.join(' ')}`,
    );
  return { strict: Boolean(opts.minimalStrict), partial };
}

export function prepareMinimal(
  config: Config,
  ids: (string | undefined)[],
  opts: MinimalOptions,
) {
  const plan = planMinimal(config, ids, opts);
  if (!plan) return { config, minimal: undefined };
  // Pin verified paths for this command only. Do not persist or expose them
  // in the minimal-mode manifest.
  const tools = { ...config.tools };
  const check = createMinimalProbe();
  for (const id of new Set(ids)) {
    if (id === undefined) continue;
    try {
      const binary = check(id, tools[id]);
      tools[id] = { ...tools[id], binary };
    } catch (e) {
      const detail = e instanceof Error ? e.message : 'CLI probe failed.';
      throw new Error(
        `Minimal mode stopped before dispatch for "${id}". ${detail}`,
      );
    }
  }
  for (const id of plan.partial)
    warn(
      `Partial support for --minimal on ${id}: ${minimalLimitation(id, config.tools[id])}`,
    );
  return { config: { ...config, tools }, minimal: plan };
}
