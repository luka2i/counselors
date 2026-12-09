import { execFileSync } from 'node:child_process';
import stripAnsi from 'strip-ansi';
import type { ToolAdapter } from '../types.js';

type Preset = ToolAdapter['models'][number];

export function parseModelCatalog(adapterId: string, output: string): Preset[] {
  const models = new Map<string, Preset>();
  for (const line of stripAnsi(output).split(/\r?\n/)) {
    const match =
      adapterId === 'grok'
        ? /^\s*[-*]\s+([\w][\w./:-]*)(?:\s+\(default\))?\s*$/.exec(line)
        : /^([\w][\w./:-]*)\t([^\t]+)$/.exec(line);
    if (!match || match[1] === 'default') continue;
    const id = match[1];
    models.set(id, {
      id,
      name: match[2]?.trim() || id,
      extraFlags: ['--model', id],
    });
  }
  return [...models.values()];
}

// Only run provider CLIs during explicit discovery, never during dispatch.
export function setupModels(adapter: ToolAdapter, binary: string | null) {
  if (!binary || (adapter.id !== 'grok' && adapter.id !== 'antigravity'))
    return adapter.models;
  try {
    const output = execFileSync(binary, ['models'], {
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
