import type { ExecResult, ToolAdapter, ToolReport } from '../types.js';

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

// Preserve the partial files for diagnostics, but never feed a clipped
// answer to a later phase as a complete success.
export function captureStatus(result: ExecResult): Partial<ToolReport> {
  return {
    ...(result.interrupted && {
      status: 'error',
      error: 'Interrupted before completion.',
    }),
    ...(result.stderrTruncated && { stderrTruncated: true }),
    ...(result.outputTruncated && {
      outputTruncated: true,
      status: result.timedOut ? 'timeout' : 'error',
      error:
        'Output exceeded the 10 MiB capture limit. Request a shorter response.',
    }),
  };
}

export function buildToolReport(
  toolId: string,
  result: ExecResult,
  adapter?: ToolAdapter,
): ToolReport {
  return {
    toolId,
    status: result.timedOut
      ? 'timeout'
      : result.exitCode === 0
        ? 'success'
        : 'error',
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    ...(result.attempts ? { attempts: result.attempts } : {}),
    wordCount: countWords(result.stdout),
    outputFile: '',
    stderrFile: '',
    error: result.exitCode !== 0 ? result.stderr.slice(0, 500) : undefined,
    ...adapter?.parseResult?.(result),
    ...captureStatus(result),
  };
}
