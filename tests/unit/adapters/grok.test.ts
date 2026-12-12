import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAdapter } from '../../../src/adapters/index.js';
import type { RunRequest } from '../../../src/types.js';

const adapter = resolveAdapter('my-grok', {
  adapter: 'grok',
  binary: 'grok',
  readOnly: { level: 'bestEffort' },
});
const request: RunRequest = {
  prompt: 'Reply OK',
  promptFilePath: '/tmp/path with spaces/prompt.md',
  cwd: '/tmp',
  outputDir: '/tmp/out',
  toolId: 'my-grok',
  timeout: 60,
  readOnlyPolicy: 'bestEffort',
  extraFlags: ['-m', 'account/model'],
};
afterEach(() => vi.unstubAllEnvs());

describe('Grok CLI', () => {
  it('uses the selected binary, file and model, restricting built-in tools per invocation', () => {
    vi.stubEnv('XAI_API_KEY', 'fixture');
    const inv = adapter.buildInvocation({ ...request, binary: '/custom/grok' });
    expect(inv.cmd).toBe('/custom/grok');
    expect(inv.cwd).toBe(request.cwd);
    expect(inv.env?.XAI_API_KEY).toBe('fixture');
    expect(inv.args).toEqual([
      '-m',
      'account/model',
      '--output-format',
      'plain',
      '--sandbox',
      'read-only',
      '--tools',
      'Read,Grep,Glob',
      '--deny',
      'Edit',
      '--deny',
      'Write',
      '--prompt-file',
      request.promptFilePath,
    ]);
    expect(adapter.readOnly.level).toBe('bestEffort');
  });
  it('passes a direct prompt for the tools test protocol', () => {
    const inv = adapter.buildInvocation({
      ...request,
      promptFilePath: '',
      readOnlyPolicy: 'none',
    });
    expect(inv.args.slice(-2)).toEqual(['-p', request.prompt]);
    expect(inv.args).not.toContain('--sandbox');
  });
  it.each([
    [0, false, 'OK', 'success'],
    [0, false, '   ', 'error'],
    [1, false, '', 'error'],
    [1, true, '', 'timeout'],
  ] as const)(
    'classifies exit %i, timeout %s, stdout %j as %s',
    (exitCode, timedOut, stdout, status) => {
      expect(
        adapter.parseResult?.({
          exitCode,
          timedOut,
          stdout,
          stderr: '',
          durationMs: 1,
        }).status,
      ).toBe(status);
    },
  );
});
