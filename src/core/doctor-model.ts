import { basename } from 'node:path';
import { isBuiltInTool } from '../adapters/index.js';
import type { DoctorCheck, ToolConfig } from '../types.js';
import { findBinary } from './discovery.js';
import { localProviders } from './model-catalog.js';
import { modelId, readModels, type Source } from './model-sources.js';
import { cloudTag } from './ollama.js';

function flag(args: string[], ...names: string[]) {
  for (const [i, arg] of args.entries()) {
    if (names.includes(arg)) return args[i + 1] ?? '';
    for (const name of names)
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
}

// A diagnostic should not advance the snapshot used by tools models --changes.
// Only ask each provider once per executable and local endpoint.
export function createModelCheck() {
  const probes = new Map<string, Promise<Source | undefined>>();
  return async (
    id: string,
    tool: ToolConfig,
    adapter: string,
    path: string,
  ): Promise<DoctorCheck | undefined> => {
    const name = `${id}: model`;
    const args = tool.extraFlags ?? [];
    let binary: string | null = path;
    let provider = adapter;
    let model = flag(args, '-m', '--model');
    if (tool.custom || tool.adapter === 'custom' || !isBuiltInTool(adapter)) {
      // Limit custom binary discovery to the two native add-local layouts.
      const command = basename(path)
        .replace(/\.(cmd|exe|bat|com)$/i, '')
        .toLowerCase();
      if (!tool.inlinePriorOutputs || !tool.stdin) return;
      if (command === 'ollama' && args[0] === 'run') provider = 'ollama';
      else if (command === 'lms' && args[0] === 'chat') provider = 'lmstudio';
      else return;
      model = args[1];
    } else if (adapter === 'codex' && args.includes('--oss')) {
      const local = localProviders.find(
        (item) => item.id === flag(args, '--local-provider'),
      );
      if (!local)
        return {
          name,
          status: 'warn',
          message: 'Cannot identify the local model provider.',
        };
      provider = local.id;
      binary = findBinary(local.commands[0]);
    }
    if (model === undefined)
      return {
        name,
        status: 'pass',
        message: 'CLI default (no pinned model).',
      };
    if (!modelId.safeParse(model).success)
      return {
        name,
        status: 'warn',
        message: 'Cannot match this model argument to a catalog ID.',
      };
    if (
      (provider === 'claude' &&
        ['opus', 'fable', 'haiku', 'sonnet'].includes(model)) ||
      (provider === 'amp' && ['smart', 'deep'].includes(model))
    ) {
      return {
        name,
        status: 'pass',
        message: `${model} (CLI alias, access untested)`,
      };
    }
    const key = JSON.stringify([provider, binary, tool.ollamaHost]);
    if (!probes.has(key))
      probes.set(
        key,
        readModels(provider, binary, tool).catch(() => undefined),
      );
    const source = await probes.get(key);
    if (
      provider === 'ollama' &&
      (cloudTag(model) ||
        source?.remoteIds?.some(
          (remote) => remote === model || remote === `${model}:latest`,
        ))
    ) {
      return {
        name,
        status: 'fail',
        message: `${model} is a cloud model in a local profile.`,
      };
    }
    if (
      !source ||
      (!source.entries.length && !localProviders.some((p) => p.id === provider))
    ) {
      return {
        name,
        status: 'warn',
        message: `${model} could not be checked. ${provider} catalog unavailable.`,
      };
    }
    const found = source.entries.some(
      (row) =>
        row.id === model ||
        (provider === 'ollama' && row.id === `${model}:latest`),
    );
    return found
      ? {
          name,
          status: 'pass',
          message: `${model} listed in ${provider} (${source.source}).`,
        }
      : {
          name,
          status: 'warn',
          message: `${model} not listed in ${provider} (${source.source}). Check the profile or CLI account.`,
        };
  };
}
