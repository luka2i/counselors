import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attemptTimeout,
  parseDelay,
  parseRetries,
  waitForDelay,
  withRetries,
} from '../../src/core/timing.js';
import type { ExecResult } from '../../src/types.js';

const failed: ExecResult = {
  exitCode: 1,
  stderr: 'HTTP 429',
  stdout: '',
  durationMs: 1,
  timedOut: false,
};
const ok = { ...failed, exitCode: 0, stderr: '', stdout: 'done' };
const policy = { retries: 3, delayMs: 100 };
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('retry timing', () => {
  it('keeps retries opt-in and validates bounds and units', () => {
    expect(parseRetries({})).toEqual({ retries: 0, delayMs: 2000 });
    expect(parseRetries({ retries: '2', retryDelay: '0.2s' })).toEqual({
      retries: 2,
      delayMs: 200,
    });
    expect(parseDelay('30s', '--round-delay', 86400000)).toBe(30000);
    for (const retries of ['1x', '-1', '4', '1.5'])
      expect(() => parseRetries({ retries })).toThrow();
    for (const retryDelay of ['5', '0s', '-1s', '1h', '1d', 'NaN'])
      expect(() => parseRetries({ retries: '1', retryDelay })).toThrow();
    expect(() => parseRetries({ retryDelay: '2s' })).toThrow();
  });

  it('doubles delays and keeps attempts inside the original timeout', async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce({ ...failed, stderr: 'HTTP 503' })
      .mockResolvedValue(ok);
    const done = withRetries('test', 1000, policy, run);
    await vi.advanceTimersByTimeAsync(300);
    expect(await done).toMatchObject({
      attempts: 3,
      stdout: 'done',
      durationMs: 300,
    });
    const deadline = Date.now() + 700;
    expect(run.mock.calls).toEqual([[1000], [900, deadline], [700, deadline]]);
  });

  const retryHeaders = [
    'Retry-After: 2',
    'Retry-After: Thu, 01 Jan 1970 00:00:02 GMT',
  ];
  it.each(retryHeaders)('respects %s', async (header) => {
    vi.setSystemTime(0);
    const run = vi
      .fn()
      .mockResolvedValueOnce({ ...failed, stderr: `429\n${header}` })
      .mockResolvedValue(ok);
    const done = withRetries('test', 5000, policy, run);
    await vi.advanceTimersByTimeAsync(1999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await done).attempts).toBe(2);
  });

  const nonRetryable = [
    { ...failed, stderr: '429\nRetry-After: 61' },
    { ...failed, stderr: '429\nRetry-After: 15' },
    { ...failed, stderr: '429 insufficient_quota' },
    {
      ...failed,
      stderr: '429 Model is not included in your weekly usage. Buy credits.',
    },
    { ...failed, stderr: 'permission denied (HTTP 503)' },
    { ...failed, stderr: '401 unauthorized' },
    { ...failed, timedOut: true },
    { ...failed, exitCode: 0 },
    { ...failed, stdout: 'partial answer' },
    { ...failed, stderr: 'unknown error' },
  ];
  it.each(nonRetryable)('skips retry for failure %#', async (result) => {
    const run = vi.fn().mockResolvedValue(result);
    const done = withRetries('test', 10_000, policy, run);
    await vi.runAllTimersAsync();
    expect((await done).attempts).toBe(1);
    expect(run).toHaveBeenCalledOnce();
  });

  it('limits retries and respects the remaining loop budget', async () => {
    const run = vi.fn().mockResolvedValue(failed);
    const done = withRetries('test', 5000, policy, run, Date.now() + 300);
    await vi.runAllTimersAsync();
    expect((await done).attempts).toBe(2);
    const capped = withRetries('test', 5000, policy, run);
    await vi.runAllTimersAsync();
    expect((await capped).attempts).toBe(4);
  });

  it('counts setup time against retries while preserving first-attempt limits', () => {
    const deadline = Date.now() + 75;
    expect(attemptTimeout(300)).toBe(300);
    expect(attemptTimeout(100, deadline)).toBe(75);
    vi.advanceTimersByTime(75);
    expect(attemptTimeout(100, deadline)).toBeUndefined();
  });

  it('clears an interrupted wait immediately', async () => {
    const control = new AbortController();
    const waiting = waitForDelay(60000, control.signal);
    control.abort();
    expect(await waiting).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
