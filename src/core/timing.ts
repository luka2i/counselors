import type { ExecResult } from '../types.js';
import { warn } from '../ui/logger.js';
import { parseDurationMs } from './cleanup.js';

export interface RetryPolicy {
  retries: number;
  delayMs: number;
}

// Owned by the CLI for its lifetime. Interrupt waits even when no child is alive.
export const shutdown = new AbortController();

export function parseDelay(input: string, flag: string, maxMs: number): number {
  const value = input.trim();
  if (value === '0' && flag === '--round-delay') return 0;
  if (/^\d+(?:\.\d+)?(?:ms|s|m|h)$/i.test(value)) {
    const ms = Math.ceil(parseDurationMs(value));
    if (ms <= maxMs && (ms > 0 || flag === '--round-delay')) return ms;
  }
  throw new Error(
    `Invalid ${flag}. Use a duration such as 500ms or 5s (maximum ${maxMs / 1000}s).`,
  );
}

export function parseRetries(opts: {
  retries?: string;
  retryDelay?: string;
}): RetryPolicy {
  const count = opts.retries ?? '0';
  if (!/^[0-3]$/.test(count))
    throw new Error('--retries must be an integer from 0 to 3.');
  if (opts.retryDelay !== undefined && count === '0')
    throw new Error('--retry-delay requires --retries greater than zero.');
  return {
    retries: Number(count),
    delayMs: parseDelay(opts.retryDelay ?? '2s', '--retry-delay', 60_000),
  };
}

export function waitForDelay(
  ms: number,
  signal = shutdown.signal,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const cancel = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

function transientFailure(result: ExecResult): boolean {
  if (result.timedOut || result.exitCode === 0 || result.stdout.trim())
    return false;
  const message = result.stderr;
  // Avoid replaying authentication, billing, usage cap or permission failures.
  if (
    /\b(?:40[013]|insufficient_quota|unauthorized|forbidden|billing|authentication|permission denied|invalid api key|usage limit|not included in your weekly usage|buy credits|quota exceeded|exhausted credits)\b/i.test(
      message,
    )
  )
    return false;
  return /\b(?:429|502|503|504|ECONNRESET|EAI_AGAIN|too many requests|rate limit(?:ed| exceeded)?|temporarily unavailable)\b/i.test(
    message,
  );
}

function retryAfterMs(stderr: string, now: number): number {
  const value = /^\s*retry-after:\s*([^\r\n]+)/im.exec(stderr)?.[1].trim();
  if (!value) return 0;
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.ceil(Number(value) * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

// Call immediately before execute. Workspace setup and adapter checks can
// exhaust a retry's budget. Returning undefined retains the previous result.
// Ordinary first attempts still have their full tool timeout.
export function attemptTimeout(remaining: number, retryDeadline?: number) {
  if (retryDeadline === undefined) return remaining;
  const left = Math.min(remaining, retryDeadline - Date.now());
  return left > 0 && !shutdown.signal.aborted ? left : undefined;
}

export async function withRetries(
  toolId: string,
  timeoutMs: number,
  policy: RetryPolicy | undefined,
  run: (
    remainingMs: number,
    retryDeadlineMs?: number,
  ) => Promise<ExecResult | undefined>,
  deadlineMs = Infinity,
): Promise<ExecResult> {
  const start = Date.now();
  const deadline = Math.min(start + timeoutMs, deadlineMs);
  let result = await run(timeoutMs);
  if (!result) throw new Error('Initial attempt did not start.');
  if (!policy?.retries) return result;
  let attempts = 1;
  while (
    attempts <= policy.retries &&
    !shutdown.signal.aborted &&
    transientFailure(result)
  ) {
    const now = Date.now();
    const delay = Math.max(
      Math.min(60_000, policy.delayMs * 2 ** (attempts - 1)),
      retryAfterMs(result.stderr, now),
    );
    // Never shorten the provider's requested wait or extend the CLI budget.
    if (delay > 60_000 || now + delay >= deadline) break;
    warn(
      `${toolId} failed temporarily. Retry ${attempts}/${policy.retries} in ${delay}ms.`,
    );
    if (!(await waitForDelay(delay))) break;
    const remaining = deadline - Date.now();
    if (remaining <= 0 || shutdown.signal.aborted) break;
    const next = await run(remaining, deadline);
    if (!next) break;
    attempts++;
    result = next;
  }
  return {
    ...result,
    attempts,
    durationMs: Math.max(result.durationMs, Date.now() - start),
  };
}
