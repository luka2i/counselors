import { afterEach, expect, it, vi } from 'vitest';
import { getAdapter } from '../../../src/adapters/index.js';
import type { ExecResult, RunRequest } from '../../../src/types.js';

const req: RunRequest = {
  prompt: 'Read this request',
  promptFilePath: '/repo/input file.md',
  outputDir: '/repo',
  cwd: '/repo',
  toolId: 'review',
  timeout: 30,
  readOnlyPolicy: 'bestEffort',
};
const empty: ExecResult = {
  exitCode: 0,
  stdout: '  ',
  stderr: '',
  timedOut: false,
  durationMs: 10,
};
afterEach(() => vi.unstubAllEnvs());

it('restricts OpenCode flags and policy', () => {
  const adapter = getAdapter('opencode');
  expect(adapter.readOnly.level).toBe('bestEffort');
  expect(() =>
    adapter.buildInvocation({ ...req, readOnlyPolicy: 'enforced' }),
  ).toThrow(/strict/);
  for (const extraFlags of [
    ['--trust'],
    ['--auto'],
    ['--model', '--force'],
    ['--mode', 'agent'],
    ['--model'],
  ]) {
    expect(() => adapter.buildInvocation({ ...req, extraFlags })).toThrow(
      /restricted/,
    );
  }
  expect(adapter.parseResult?.(empty)).toMatchObject({
    status: 'error',
    error: expect.stringMatching(/empty/),
  });
  expect(adapter.parseResult?.({ ...empty, timedOut: true })).toMatchObject({
    status: 'timeout',
  });
});

it('restricts OpenCode tools and keeps nested model IDs intact', () => {
  vi.stubEnv('CURSOR_API_KEY', 'test-value');
  const extraFlags = [
    '--model',
    'lm_studio/qwen/qwen3.6-27b',
    '--variant',
    'high',
  ];
  const adapter = getAdapter('opencode');
  const invocation = adapter.buildInvocation({ ...req, extraFlags });
  expect(invocation).toMatchObject({
    cmd: 'opencode',
    args: ['run', '--pure', ...extraFlags],
    stdin: req.prompt,
  });
  expect(invocation.env).not.toHaveProperty('CURSOR_API_KEY');
  expect(JSON.parse(invocation.env?.OPENCODE_PERMISSION ?? '{}')).toMatchObject(
    {
      '*': 'deny',
      bash: 'deny',
      edit: 'deny',
      external_directory: 'deny',
      read: { '*': 'allow', '*.env': 'deny', '*.env.*': 'deny' },
    },
  );
  expect(
    adapter.buildInvocation({ ...req, readOnlyPolicy: 'none' }).env,
  ).toBeUndefined();
  expect(
    adapter.parseResult?.({
      ...empty,
      exitCode: 1,
      stderr: 'Unrecognized flag: --pure in command opencode run',
    }).error,
  ).toContain('OpenCode 1.x');
});
