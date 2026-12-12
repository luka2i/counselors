import { expect, it } from 'vitest';
import { getAdapter } from '../../src/adapters/index.js';
import { reportRecord } from '../../src/core/comparison.js';
import type { RunRequest } from '../../src/types.js';

it('bounds the serialized record including JSON escapes and multibyte content', () => {
  const text = '🐝\n"\\@foo'.repeat(100);
  const record = reportRecord('alpha', text, 250);
  expect(record?.truncated).toBe(true);
  const json = record?.json ?? '';
  expect(Buffer.byteLength(json)).toBeLessThanOrEqual(250);
  expect(json).not.toMatch(/@|\uFFFD|\n/);
  expect(text.startsWith(JSON.parse(json).excerpt)).toBe(true);
  expect(reportRecord('alpha', '   ', 100)).toBeUndefined();
  expect(reportRecord('alpha', 'text', 1)).toBeUndefined();
});

it('disables extra tools where supported during comparison', () => {
  const req: RunRequest = {
    synthesis: true,
    toolId: 'judge',
    prompt: 'Only these reports',
    cwd: '/temp',
    outputDir: '/out',
    timeout: 5,
    promptFilePath: '/temp/prompt.md',
    readOnlyPolicy: 'bestEffort',
  };
  const codex = getAdapter('codex').buildInvocation(req);
  expect(codex.args).toContain('web_search=disabled');
  expect(codex.stdin).toBe(req.prompt);
  const claude = getAdapter('claude').buildInvocation(req);
  expect(claude.args[claude.args.indexOf('--tools') + 1]).toBe('');
  expect(claude.stdin).toBe(req.prompt);
  const amp = getAdapter('amp').buildInvocation(req);
  expect(amp.stdin).not.toContain('oracle');
  const opencode = getAdapter('opencode').buildInvocation(req);
  expect(JSON.parse(opencode.env?.OPENCODE_PERMISSION ?? '{}')).toEqual({
    '*': 'deny',
  });
});
