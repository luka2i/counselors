import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import ampDeepSettings from '../../assets/amp-deep-settings.json';
import ampReadonlySettings from '../../assets/amp-readonly-settings.json';
import {
  AMP_DEEP_SETTINGS_FILE,
  AMP_SETTINGS_FILE,
  CONFIG_DIR,
  CONFIG_FILE_MODE,
} from '../constants.js';

export function copyAmpSettings(): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(
    AMP_SETTINGS_FILE,
    `${JSON.stringify(ampReadonlySettings, null, 2)}\n`,
    { mode: CONFIG_FILE_MODE },
  );
  writeFileSync(
    AMP_DEEP_SETTINGS_FILE,
    `${JSON.stringify(ampDeepSettings, null, 2)}\n`,
    { mode: CONFIG_FILE_MODE },
  );
}

// Strict mode trusts only a nonempty subset of the bundled read-only
// allowlist. Unknown settings can change the effective permissions.
export function hasReadOnlyAmpSettings(): boolean {
  try {
    const stat = lstatSync(AMP_SETTINGS_FILE);
    if (!stat.isFile() || stat.size > 64 * 1024) return false;
    const settings = JSON.parse(readFileSync(AMP_SETTINGS_FILE, 'utf8'));
    const tools = settings?.['amp.tools.enable'];
    return (
      Array.isArray(tools) &&
      tools.length > 0 &&
      Object.keys(settings).length === 1 &&
      tools.every((tool) =>
        ampReadonlySettings['amp.tools.enable'].includes(tool),
      )
    );
  } catch {
    return false;
  }
}
