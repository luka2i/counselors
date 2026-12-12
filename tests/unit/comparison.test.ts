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

it.each(['gemini', 'amp'])(
  'sends council prompts to %s within their serialized byte limit',
  (id) => {
    const prompt = 'я'.repeat(4096);
    const inv = getAdapter(id).buildInvocation({
      synthesis: true,
      council: true,
      toolId: id,
      prompt,
      cwd: '/tmp',
      outputDir: '/out',
      timeout: 5,
      promptFilePath: '/tmp/prompt.md',
      readOnlyPolicy: 'bestEffort',
      extraFlags: id === 'amp' ? ['-m', 'deep'] : [],
    });
    expect(inv.stdin).toBe(prompt);
    expect(Buffer.byteLength(inv.stdin!)).toBe(8192);
  },
);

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
  expect(codex.args).toContain('shell_tool');
  expect(codex.args).toContain('unified_exec');
  const agy = getAdapter('antigravity').buildInvocation(req);
  expect(
    JSON.parse(agy.args[agy.args.indexOf('--settings') + 1]).permissions.allow,
  ).toEqual(['read_file(/temp/prompt.md)']);
  expect(agy.args).toContain('--disable-slash-commands');
  const claude = getAdapter('claude').buildInvocation(req);
  expect(claude.args[claude.args.indexOf('--tools') + 1]).toBe('');
  expect(claude.stdin).toBe(req.prompt);
  const amp = getAdapter('amp').buildInvocation(req);
  expect(amp.stdin).not.toContain('oracle');
  const deep = getAdapter('amp').buildInvocation({
    ...req,
    extraFlags: ['-m', 'deep'],
  });
  for (const invocation of [amp, deep]) {
    expect(invocation.args.slice(-2)).toEqual([
      '--settings-file',
      './comparison.json',
    ]);
  }
  const gemini = getAdapter('gemini').buildInvocation(req);
  expect(gemini.args).toContain('./comparison.toml');
  expect(gemini.args).not.toContain('--allowed-tools');
  const grok = getAdapter('grok').buildInvocation(req);
  expect(grok.args).toContain('--disable-web-search');
  expect(grok.args).not.toContain('--disallowed-tools');
  expect(grok.args).toContain('--tools');
  expect(grok.args[grok.args.indexOf('--tools') + 1]).toBe('');
  expect(grok.args.join(' ')).toContain('--deny Read --deny Grep');
  expect(
    JSON.parse(agy.args[agy.args.indexOf('--settings') + 1]).permissions.deny,
  ).toEqual(['write_file(*)', 'command(*)']);
  expect(agy.args).toContain('--sandbox');
  const opencode = getAdapter('opencode').buildInvocation(req);
  expect(JSON.parse(opencode.env?.OPENCODE_PERMISSION ?? '{}')).toEqual({
    '*': 'deny',
  });
});
