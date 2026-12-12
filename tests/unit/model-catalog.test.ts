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

it('keeps only visible Codex models and builds flags locally', () => {
  const data = {
    models: [
      {
        slug: 'gpt-current',
        display_name: 'Current',
        extraFlags: ['--unsafe'],
        visibility: 'list',
      },
      { slug: 'hidden', visibility: 'hide' },
      { slug: '--flag' },
      { slug: 'new\nline' },
      { slug: 'x'.repeat(257) },
      { slug: 'disabled', disabled: true },
    ],
  };
  expect(parseModelCatalog('codex', JSON.stringify(data))).toEqual([
    { id: 'gpt-current', name: 'Current', extraFlags: ['-m', 'gpt-current'] },
  ]);
});

it('reads Amp IDs and Claude Code catalogs without executing metadata', () => {
  expect(parseModelCatalog('amp', '["vendor/a","vendor/a","--bad"]')).toEqual([
    expect.objectContaining({
      id: 'vendor/a',
      extraFlags: ['--model', 'vendor/a'],
    }),
  ]);
  const data = {
    catalog: {
      config: {
        models: [
          { id: 'claude-next', name: 'Next\n--fake' },
          { id: 'claude-new', name: '\x1b[32mNew\x1b[0m' },
        ],
      },
    },
  };
  expect(
    parseModelCatalog('claude', JSON.stringify(data)).map((m) => m.name),
  ).toEqual(['claude-next', 'New']);
  expect(() => parseModelCatalog('amp', '{"error":"login"}')).toThrow();
});

it('recognizes only Ollama digest rows and LM Studio chat models', () => {
  const text =
    'NAME ID SIZE MODIFIED\norg/my-model:7b a0941b45e361 3 GB today\nwarning: retry';
  expect(parseModelCatalog('ollama', text)).toEqual([
    expect.objectContaining({
      id: 'org/my-model:7b',
      extraFlags: ['run', 'org/my-model:7b'],
    }),
  ]);
  const lms = JSON.stringify([
    { modelKey: 'qwen/chat', type: 'llm' },
    { modelKey: 'embed', type: 'embedding' },
  ]);
  expect(parseModelCatalog('lmstudio', lms)).toEqual([
    expect.objectContaining({
      id: 'qwen/chat',
      extraFlags: [
        'chat',
        'qwen/chat',
        '--dont-fetch-catalog',
        '-p',
        'Respond to the supplied prompt.',
      ],
    }),
  ]);
});
