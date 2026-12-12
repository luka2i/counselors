import { join } from 'node:path';
import pLimit from 'p-limit';
import { resolveAdapter } from '../adapters/index.js';
import { sanitizeId } from '../constants.js';
import type {
  Config,
  ReadOnlyLevel,
  RunRequest,
  ToolReport,
} from '../types.js';
import { debug } from '../ui/logger.js';
import {
  captureAmpUsage,
  computeAmpCostFromSnapshots,
  execute,
} from './executor.js';
import { safeWriteFile } from './fs-utils.js';
import { eligibleToolIds } from './read-only.js';
import { type RetryPolicy, shutdown, withRetries } from './timing.js';

export interface ProgressEvent {
  toolId: string;
  event: 'started' | 'completed';
  report?: ToolReport;
  pid?: number;
}

export interface DispatchOptions {
  council?: boolean;
  synthesis?: boolean;
  retry?: RetryPolicy;
  deadlineMs?: number;
  config: Config;
  toolIds: string[];
  promptFilePath: string;
  promptContent: string;
  textOnlyPrompt?: string;
  onReportText?: (id: string, text: string) => void;
  outputDir: string;
  readOnlyPolicy: ReadOnlyLevel;
  cwd: string;
  onProgress?: (event: ProgressEvent) => void;
}

/**
 * Dispatch prompts to all selected tools in parallel with bounded concurrency.
 */
export async function dispatch(
  options: DispatchOptions,
): Promise<ToolReport[]> {
  const {
    config,
    toolIds,
    promptFilePath,
    promptContent,
    outputDir,
    readOnlyPolicy,
    cwd,
    onProgress,
  } = options;
  const limit = pLimit(config.defaults.maxParallel);

  const eligibleTools = eligibleToolIds(config, toolIds, readOnlyPolicy);

  const tasks = eligibleTools.map((id) =>
    limit(async (): Promise<ToolReport> => {
      const toolConfig = config.tools[id];
      const adapter = resolveAdapter(id, toolConfig);

      const toolTimeout = toolConfig.timeout ?? config.defaults.timeout;
      const toolTimeoutMs = toolTimeout * 1000;

      const req: RunRequest = {
        ...(options.council ? { council: true } : {}),
        ...(options.synthesis ? { synthesis: true } : {}),
        prompt: toolConfig.inlinePriorOutputs
          ? (options.textOnlyPrompt ?? promptContent)
          : promptContent,
        promptFilePath,
        toolId: id,
        outputDir,
        readOnlyPolicy,
        timeout: toolTimeout,
        cwd,
        binary: toolConfig.binary,
        extraFlags: toolConfig.extraFlags,
      };

      // Amp cost tracking: capture usage before
      const isAmp = (toolConfig.adapter ?? id) === 'amp';
      const comparisonDeadline = options.synthesis
        ? Math.min(options.deadlineMs ?? Infinity, Date.now() + toolTimeoutMs)
        : Infinity;
      const usageBefore = isAmp
        ? await captureAmpUsage(comparisonDeadline)
        : null;

      const result = await withRetries(
        id,
        toolTimeoutMs,
        options.retry,
        (remaining) => {
          // Check permissions after queueing and again after every backoff.
          if (readOnlyPolicy === 'enforced') {
            eligibleToolIds(config, [id], readOnlyPolicy);
          }
          const invocation = adapter.buildInvocation(req);
          debug(`Dispatching ${id}`);
          // Ordinary rounds may finish past --duration. The optional final
          // comparison must fit into the remaining loop budget.
          const timeout = options.synthesis
            ? Math.min(remaining, comparisonDeadline - Date.now())
            : remaining;
          if (options.synthesis && (timeout <= 0 || shutdown.signal.aborted))
            throw new Error('No time left for the comparison.');
          return execute(invocation, timeout, (pid) => {
            onProgress?.({ toolId: id, event: 'started', pid });
          });
        },
        options.synthesis ? comparisonDeadline : options.deadlineMs,
      );

      // Amp cost tracking: capture usage after
      const usageAfter =
        isAmp && usageBefore ? await captureAmpUsage(comparisonDeadline) : null;
      const cost =
        isAmp && usageBefore && usageAfter
          ? computeAmpCostFromSnapshots(usageBefore, usageAfter)
          : undefined;

      // Write output files
      const safeId = sanitizeId(id);
      const outputFile = join(outputDir, `${safeId}.md`);
      const stderrFile = join(outputDir, `${safeId}.stderr`);

      safeWriteFile(outputFile, result.stdout);
      safeWriteFile(stderrFile, result.stderr);

      if (cost) {
        const statsFile = join(outputDir, `${safeId}.stats.json`);
        safeWriteFile(statsFile, JSON.stringify({ cost }, null, 2));
      }

      const parsed = adapter.parseResult?.(result) ?? {};

      const report: ToolReport = {
        toolId: id,
        // Defaults (overridden by adapter's parseResult)
        status: 'error',
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        ...(result.attempts ? { attempts: result.attempts } : {}),
        wordCount: 0,
        // Adapter-authoritative fields
        ...parsed,
        // Dispatcher-only fields (never overridden by adapter)
        outputFile,
        stderrFile,
        cost: cost ?? undefined,
        // An adapter's parseResult may know a failure exitCode alone can't
        // express (e.g. a tool that exits 0 on a permission denial) —
        // let it supply the message; only fall back to stderr otherwise.
        error:
          parsed.error ??
          (result.exitCode !== 0 ? result.stderr.slice(0, 500) : undefined),
      };

      onProgress?.({ toolId: id, event: 'completed', report });

      if (report.status === 'success')
        options.onReportText?.(id, result.stdout);
      return report;
    }),
  );

  const results = await Promise.allSettled(tasks);

  return results.map((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    return {
      toolId: eligibleTools[i],
      status: 'error' as const,
      exitCode: 1,
      durationMs: 0,
      wordCount: 0,
      outputFile: '',
      stderrFile: '',
      error: r.reason?.message ?? 'Unknown error',
    };
  });
}
