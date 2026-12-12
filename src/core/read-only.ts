import { resolveAdapter } from '../adapters/index.js';
import type { Config, ReadOnlyLevel } from '../types.js';
import { warn } from '../ui/logger.js';

export function eligibleToolIds(
  config: Config,
  toolIds: string[],
  readOnlyPolicy: ReadOnlyLevel,
): string[] {
  const eligibleTools = toolIds.filter((id) => {
    const toolConfig = config.tools[id];
    if (!Object.hasOwn(config.tools, id) || !toolConfig) {
      warn(`Tool "${id}" not configured, skipping.`);
      return false;
    }

    if (readOnlyPolicy === 'enforced') {
      const adapter = resolveAdapter(id, toolConfig);
      const effectiveLevel = adapter.getEffectiveReadOnlyLevel(toolConfig);
      if (effectiveLevel !== 'enforced') {
        warn(
          `Skipping "${id}" — read-only level is "${effectiveLevel}", policy requires "enforced".`,
        );
        return false;
      }
    }

    return true;
  });

  if (eligibleTools.length === 0) {
    throw new Error('No eligible tools after read-only policy filtering.');
  }

  return eligibleTools;
}
