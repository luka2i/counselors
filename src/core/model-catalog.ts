import { execFileSync } from 'node:child_process';
import stripAnsi from 'strip-ansi';
import { sanitizeId } from '../constants.js';
import type { ToolAdapter } from '../types.js';
import { discoverTool, findBinary } from './discovery.js';

type Preset = ToolAdapter['models'][number];

export function parseModelCatalog(adapterId: string, output: string): Preset[] {
  const models = new Map<string, Preset>();
  for (const line of stripAnsi(output).split(/\r?\n/)) {
    let match: RegExpExecArray | null;
    switch (adapterId) {
      case 'grok':
        match = /^\s*[-*]\s+([\w][\w./:-]*)(?:\s+\(default\))?\s*$/.exec(line);
        break;
      case 'antigravity':
        match = /^([\w][\w./:-]*)\t([^\t]+)$/.exec(line);
        break;
      case 'opencode':
        match = /^([\w][\w.-]*\/[\w][\w./:+-]*)$/.exec(line.trim());
        break;
      default:
        continue;
    }
    if (!match || match[1] === 'default') continue;
    const id = match[1];
    models.set(id, {
      id,
      ...(sanitizeId(id) === id
        ? {}
        : { compoundId: `${adapterId}-${sanitizeId(id)}` }),
      name: match[2]?.trim() || id,
      extraFlags: ['--model', id],
    });
  }
  return [...models.values()];
}

// Only run provider CLIs during explicit discovery, never during dispatch.
export function setupModels(adapter: ToolAdapter, binary?: string | null) {
  const commands: Record<string, string[]> = {
    grok: ['models'],
    antigravity: ['models'],
    opencode: ['models', '--pure'],
  };
  if (!Object.hasOwn(commands, adapter.id)) return adapter.models;
  if (binary === undefined) {
    binary =
      adapter.commands.length > 1
        ? discoverTool(adapter.commands).path
        : findBinary(adapter.commands[0]);
  }
  if (!binary) return adapter.models;
  try {
    const output = execFileSync(binary, commands[adapter.id], {
      encoding: 'utf8',
      timeout: 8000,
      maxBuffer: 256 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return [...adapter.models, ...parseModelCatalog(adapter.id, output)];
  } catch {
    // Offline and older CLIs can still use the CLI default or a custom model ID.
    return adapter.models;
  }
}
