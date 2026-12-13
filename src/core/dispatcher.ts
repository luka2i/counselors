import { join } from 'node:path';
import pLimit from 'p-limit';
import { profileAdapter, resolveAdapter } from '../adapters/index.js';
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
import { promptDigest } from './prompt-builder.js';
import { eligibleToolIds } from './read-only.js';
import { withReviewWorkspace } from './review-workspace.js';
import { captureStatus } from './text-utils.js';
import {
  attemptTimeout,
  type RetryPolicy,
  shutdown,
  withRetries,
} from './timing.js';

export interface ProgressEvent {
  toolId: string;
  event: 'started' | 'completed';
  report?: ToolReport;
  pid?: number;
}

// Reviewers receive temporary paths instead of using the project workspace.
export type DispatchOptions = DispatchSettings &
  (
    | { synthesis: true; cwd?: string; promptFilePath?: string }
    | { synthesis?: false; cwd: string; promptFilePath: string }
  );
interface DispatchSettings {
  minimal?: boolean;
  council?: boolean;
  retry?: RetryPolicy;
  deadlineMs?: number;
  config: Config;
  toolIds: string[];
  promptContent: string;
  textOnlyPrompt?: string;
  onReportText?: (id: string, text: string) => void;
  outputDir: string;
  readOnlyPolicy: ReadOnlyLevel;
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
    promptContent,
    outputDir,
    readOnlyPolicy,
    onProgress,
  } = options;
  const limit = pLimit(config.defaults.maxParallel);

  const eligibleTools = eligibleToolIds(config, toolIds, readOnlyPolicy);

  const tasks = eligibleTools.map((id) =>
    limit(async (): Promise<ToolReport> => {
      const toolConfig = config.tools[id];
      const adapter = resolveAdapter(id, toolConfig);
      const provider = profileAdapter(id, toolConfig);

      const toolTimeout = toolConfig.timeout ?? config.defaults.timeout;
      const toolTimeoutMs = toolTimeout * 1000;

      const req: Omit<RunRequest, 'cwd' | 'promptFilePath'> = {
        ...(options.council ? { council: true } : {}),
        ...(options.synthesis ? { synthesis: true } : {}),
        ...(options.minimal ? { minimal: true } : {}),
        prompt:
          options.minimal || toolConfig.inlinePriorOutputs
            ? (options.textOnlyPrompt ?? promptContent)
            : promptContent,
        toolId: id,
        outputDir,
        readOnlyPolicy,
        timeout: toolTimeout,
        binary: toolConfig.binary,
        extraFlags: toolConfig.extraFlags,
      };

      // Usage probes run in the project with ordinary settings.
      const isAmp = !options.minimal && !options.council && provider === 'amp';
      const comparisonDeadline = options.synthesis
        ? Math.min(options.deadlineMs ?? Infinity, Date.now() + toolTimeoutMs)
        : Infinity;
      const usageBefore = isAmp
        ? await captureAmpUsage(toolConfig.binary, comparisonDeadline)
        : null;

      const runAttempts = (workspace: RunRequest | 'fresh') =>
        withRetries(
          id,
          toolTimeoutMs,
          options.retry,
          (remaining, retryDeadline) => {
            // Check permissions after queueing and again after every backoff.
            if (readOnlyPolicy === 'enforced') {
              eligibleToolIds(config, [id], readOnlyPolicy);
            }
            const invoke = async (request: RunRequest) => {
              const invocation = adapter.buildInvocation(request);
              debug(`Dispatching ${id}`);
              const left = attemptTimeout(remaining, retryDeadline);
              if (left === undefined) return;
              // Only the final comparison must finish inside --duration.
              const timeout = Math.min(left, comparisonDeadline - Date.now());
              if (
                options.synthesis &&
                (timeout <= 0 || shutdown.signal.aborted)
              )
                throw new Error('No time left for the comparison.');
              return execute(invocation, timeout, (pid) => {
                onProgress?.({ toolId: id, event: 'started', pid });
              });
            };
            return workspace === 'fresh'
              ? withReviewWorkspace(req, provider, invoke)
              : invoke(workspace);
          },
          options.synthesis ? comparisonDeadline : options.deadlineMs,
        );

      // Normal comparisons share one workspace across retries. Attempts in minimal mode
      // must never inherit files created by a previous CLI process.
      const result = options.minimal
        ? await runAttempts('fresh')
        : options.synthesis
          ? await withReviewWorkspace(req, provider, runAttempts)
          : await runAttempts({
              ...req,
              cwd: options.cwd,
              promptFilePath: options.promptFilePath,
            });

      // Amp cost tracking: capture usage after
      const usageAfter =
        isAmp && usageBefore
          ? await captureAmpUsage(toolConfig.binary, comparisonDeadline)
          : null;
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

      const parsed = {
        ...adapter.parseResult?.(result),
        ...captureStatus(result),
      };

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
        ...(parsed.status === 'success' && {
          outputSha256: promptDigest(result.stdout),
        }),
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
