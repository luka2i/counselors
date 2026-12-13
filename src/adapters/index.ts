import { nativeProvider } from '../core/model-catalog.js';
import type { ToolAdapter, ToolConfig } from '../types.js';
import { AmpAdapter } from './amp.js';
import { AntigravityAdapter } from './antigravity.js';
import { ClaudeAdapter } from './claude.js';
import { CodexAdapter } from './codex.js';
import { CustomAdapter } from './custom.js';
import { GeminiAdapter } from './gemini.js';
import { GrokAdapter } from './grok.js';
import { OpenCodeAdapter } from './opencode.js';

const builtInAdapters: Record<string, () => ToolAdapter> = {
  claude: () => new ClaudeAdapter(),
  codex: () => new CodexAdapter(),
  gemini: () => new GeminiAdapter(),
  grok: () => new GrokAdapter(),
  amp: () => new AmpAdapter(),
  antigravity: () => new AntigravityAdapter(),
  opencode: () => new OpenCodeAdapter(),
};

export function getAdapter(id: string, config?: ToolConfig): ToolAdapter {
  if (config?.custom || config?.adapter === 'custom')
    return new CustomAdapter(id, config);
  if (Object.hasOwn(builtInAdapters, id)) {
    return builtInAdapters[id]();
  }
  if (config) {
    return new CustomAdapter(id, config);
  }
  throw new Error(
    `Unknown tool: ${id}. Use "counselors tools add" to configure it.`,
  );
}

export function getAllBuiltInAdapters(): ToolAdapter[] {
  return Object.values(builtInAdapters).map((fn) => fn());
}

export function isBuiltInTool(id: string): boolean {
  return Object.hasOwn(builtInAdapters, id);
}

export function getBuiltInToolIds(): string[] {
  return Object.keys(builtInAdapters);
}

export function profileAdapter(id: string, config: ToolConfig): string {
  const name = config.adapter ?? id;
  if (config.custom) return 'custom';
  if (config.adapter === 'cursor') return 'cursor';
  return isBuiltInTool(name) ? name : 'custom';
}

export function diagnosticProvider(id: string, config: ToolConfig) {
  const name = profileAdapter(id, config);
  if (name === 'cursor') return 'grok';
  return name === 'custom' ? (nativeProvider(config) ?? 'custom') : name;
}

export function resolveAdapter(
  id: string,
  toolConfig: ToolConfig,
): ToolAdapter {
  // Only the early 0.7 preview wrote this adapter key. Preserve user-defined
  // tools named "cursor" and never create another profile during discovery.
  if (toolConfig.adapter === 'cursor' && !toolConfig.custom)
    return new GrokAdapter('cursor');
  const baseId = profileAdapter(id, toolConfig);
  if (baseId === 'codex' && toolConfig.ollamaHost)
    return new CodexAdapter(toolConfig.ollamaHost);
  return isBuiltInTool(baseId)
    ? getAdapter(baseId)
    : new CustomAdapter(id, toolConfig);
}
