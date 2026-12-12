import { expect, it } from 'vitest';
import { parseModelCatalog } from '../../src/core/model-catalog.js';

it('reads grok model rows without turning login metadata or the default alias into model IDs', () => {
  expect(
    parseModelCatalog(
      'grok',
      'Logged in\n  - default\n  * grok-4.7 (default)\n - composer-2.5\n - grok-4.7',
    ).map((m) => m.id),
  ).toEqual(['grok-4.7', 'composer-2.5']);
});
it('keeps the exact Antigravity model ID and readable name', () => {
  expect(
    parseModelCatalog(
      'antigravity',
      'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\n',
    ),
  ).toEqual([
    {
      id: 'gemini-4-neon-xhigh',
      name: 'Gemini 4 Neon (XHigh)',
      extraFlags: ['--model', 'gemini-4-neon-xhigh'],
    },
  ]);
});

it('keeps nested OpenCode model IDs separate from profile names', () => {
  const id = 'lm_studio/qwen/qwen3.6-27b';
  expect(
    parseModelCatalog(
      'opencode',
      [id, id, 'Error: offline', '--flag/value', 'provider/one two'].join('\n'),
    ),
  ).toEqual([
    {
      id,
      compoundId: 'opencode-lm_studio_qwen_qwen3.6-27b',
      name: id,
      extraFlags: ['--model', id],
    },
  ]);
});

it('accepts Cursor model rows, skips banners and strips terminal colors', () => {
  expect(
    parseModelCatalog(
      'cursor',
      'Available models\n\x1b[32mcomposer-2.5\x1b[0m - Composer 2.5\nauto\tAuto\nError: Authentication required',
    ),
  ).toEqual([
    {
      id: 'composer-2.5',
      name: 'Composer 2.5',
      extraFlags: ['--model', 'composer-2.5'],
    },
    { id: 'auto', name: 'Auto', extraFlags: ['--model', 'auto'] },
  ]);
});
