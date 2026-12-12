import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getAllBuiltInAdapters,
  resolveAdapter,
} from '../../../src/adapters/index.js';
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

describe('Grok Build', () => {
  it('exposes one provider and keeps custom Cursor tools independent', () => {
    expect(adapter.displayName).toBe('Grok Build');
    expect(adapter.commands).toEqual(['grok', 'agent', 'cursor-agent']);
    const ids = getAllBuiltInAdapters().map((a) => a.id);
    expect(ids.filter((id) => id === 'grok')).toHaveLength(1);
    expect(ids).not.toContain('cursor');
    const custom = resolveAdapter('cursor', {
      binary: 'my-wrapper',
      custom: true,
      stdin: true,
      readOnly: { level: 'none' },
    });
    expect(custom.buildInvocation(request)).toMatchObject({
      cmd: 'my-wrapper',
      stdin: request.prompt,
    });
  });
  it('keeps a preview profile on its selected model after a Grok migration', () => {
    const saved = resolveAdapter('cursor-default', {
      adapter: 'cursor',
      binary: 'grok',
      readOnly: { level: 'bestEffort' },
    });
    expect(saved.id).toBe('grok');
    const config = {
      ...request,
      binary: 'grok',
      extraFlags: ['--model', 'composer-2.5'],
    };
    expect(saved.buildInvocation(config).args).toEqual(
      adapter.buildInvocation(config).args,
    );
    expect(() =>
      saved.buildInvocation({ ...config, extraFlags: ['--trust'] }),
    ).toThrow(/restricted/);
  });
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
