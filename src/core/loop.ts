import { mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Config, ReadOnlyLevel, RoundManifest } from '../types.js';
import { truncateUtf8 } from './context.js';
import type { ProgressEvent } from './dispatcher.js';
import { dispatch } from './dispatcher.js';
import { clearSigintExit } from './executor.js';
import { safeWriteFile } from './fs-utils.js';
import { synthesize } from './synthesis.js';
import { type RetryPolicy, waitForDelay } from './timing.js';

export interface LoopOptions {
  minimal?: boolean;
  retry?: RetryPolicy;
  roundDelayMs?: number;
  onRoundDelay?: (delayMs: number, round: number) => void;
  config: Config;
  toolIds: string[];
  promptContent: string;
  promptFilePath: string;
  outputDir: string;
  readOnlyPolicy: ReadOnlyLevel;
  cwd: string;
  rounds: number;
  durationMs?: number;
  /** Word count ratio threshold for early stop (default: 0.3). */
  convergenceThreshold?: number;
  reserveComparison?: boolean;
  onReportText?: (id: string, text: string) => void;
  onRoundStart?: (round: number) => void;
  onRoundComplete?: (round: number, manifest: RoundManifest) => void;
  onConvergence?: (round: number, ratio: number) => void;
  onProgress?: (event: ProgressEvent) => void;
}

export interface LoopResult {
  rounds: RoundManifest[];
  outcome: 'completed' | 'aborted' | 'converged' | 'incomplete';
}

const MAX_PRIOR_REPORT_REFS = 8;

/** Sum word counts across all tool reports in a round. */
function totalWordCount(round: RoundManifest): number {
  return round.tools.reduce((sum, r) => sum + r.wordCount, 0);
}

/**
 * Run multiple dispatch rounds, feeding prior round outputs into subsequent rounds.
 */
export async function runLoop(options: LoopOptions): Promise<LoopResult> {
  const {
    config,
    toolIds,
    promptContent,
    outputDir,
    readOnlyPolicy,
    cwd,
    rounds: maxRounds,
    durationMs,
    convergenceThreshold = 0.3,
    onRoundStart,
    onRoundComplete,
    onConvergence,
    onProgress,
  } = options;

  const needsText =
    options.minimal ||
    toolIds.some((id) => config.tools[id]?.inlinePriorOutputs);
  const contextBytes =
    Math.max(0, Math.min(config.defaults.maxContextKb, 1024)) * 1024;
  const priorText: string[] = [];
  const startTime = Date.now();
  const deadline = durationMs == null ? Infinity : startTime + durationMs;
  const completedRounds: RoundManifest[] = [];
  let outcome: LoopResult['outcome'] = 'completed';
  let aborted = false;
  let lastRoundMs = 0;

  const interrupt = (signal: NodeJS.Signals) => {
    aborted = true;
    outcome = 'aborted';
    // Ctrl+C allows the current round's manifests to be written.
    if (signal === 'SIGINT') clearSigintExit();
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.on(signal, interrupt);

  try {
    for (let round = 1; round <= maxRounds; round++) {
      // Check stop conditions before starting a new round
      if (aborted) break;
      if (round > 1) {
        const delay = options.roundDelayMs ?? 0;
        // Do not spend the last available time waiting for a round that
        // would leave no room for the requested final comparison.
        if (
          options.reserveComparison &&
          Date.now() + delay + 2 * lastRoundMs >= deadline
        )
          break;
        if (Date.now() + delay >= deadline) {
          outcome = 'aborted';
          break;
        }
        if (delay > 0) {
          options.onRoundDelay?.(delay, round);
          if (
            !(await waitForDelay(delay)) ||
            aborted ||
            Date.now() >= deadline
          ) {
            outcome = 'aborted';
            break;
          }
        }
      }

      const roundStart = Date.now();
      onRoundStart?.(round);

      // Output layout: {outputDir}/round-{N}/{tool-id}.md, round-notes.md, prompt.md
      const roundDir = join(outputDir, `round-${round}`);
      mkdirSync(roundDir, { recursive: true });

      const roundPromptFile = resolve(roundDir, 'prompt.md');
      const paths = options.minimal
        ? []
        : collectPriorOutputPaths(outputDir, completedRounds);

      // Text-only providers cannot open @file references. Keep bounded excerpts of
      // actual responses in memory, without expanding paths supplied in prompts.
      const textOnlyPrompt = priorText.length
        ? `${promptContent}\n\nPrior round responses (review and refine):\n${priorText.join('\n')}`
        : promptContent;
      const roundPrompt = options.minimal
        ? textOnlyPrompt
        : paths.length
          ? augmentPromptWithPriorOutputs(promptContent, paths)
          : promptContent;
      safeWriteFile(roundPromptFile, roundPrompt);
      const reports = await dispatch({
        minimal: options.minimal,
        retry: options.retry,
        deadlineMs: deadline,
        config,
        toolIds,
        promptFilePath: roundPromptFile,
        promptContent: roundPrompt,
        textOnlyPrompt,
        onReportText:
          options.onReportText || (needsText && contextBytes > 0)
            ? (id, text) => {
                options.onReportText?.(id, text);
                if (!needsText || !contextBytes) return;
                const limit = Math.floor(contextBytes / MAX_PRIOR_REPORT_REFS);
                const excerpt = truncateUtf8(text, limit);
                priorText.push(`Round ${round}, ${id}:\n${excerpt}`);
                if (priorText.length > MAX_PRIOR_REPORT_REFS) priorText.shift();
              }
            : undefined,
        outputDir: roundDir,
        readOnlyPolicy,
        cwd,
        onProgress,
      });

      // Build round manifest
      const roundManifest: RoundManifest = {
        round,
        timestamp: new Date().toISOString(),
        tools: reports,
      };

      // Synthesize round results
      const roundSynthesis = synthesize(
        {
          timestamp: roundManifest.timestamp,
          slug: `round-${round}`,
          prompt: roundPrompt.slice(0, 200),
          promptSource: 'inline',
          readOnlyPolicy,
          tools: reports,
        },
        roundDir,
      );
      safeWriteFile(resolve(roundDir, 'round-notes.md'), roundSynthesis);

      lastRoundMs = Date.now() - roundStart;
      completedRounds.push(roundManifest);
      onRoundComplete?.(round, roundManifest);

      if (aborted) break;
      // A failed round provides no evidence of convergence. Stop before
      // spending more calls on a task with incomplete prior responses.
      if (
        reports.length !== toolIds.length ||
        reports.some((r) => r.status !== 'success' || !r.wordCount)
      ) {
        outcome = 'incomplete';
        break;
      }
      const previous = completedRounds.at(-2);
      if (
        previous?.tools.every(({ toolId }) =>
          reports.some((r) => r.toolId === toolId),
        )
      ) {
        const ratio = totalWordCount(roundManifest) / totalWordCount(previous);
        if (ratio < convergenceThreshold) {
          outcome = 'converged';
          onConvergence?.(round, ratio);
          break;
        }
      }
    }
  } finally {
    for (const signal of signals) process.removeListener(signal, interrupt);
  }

  return { rounds: completedRounds, outcome };
}

/**
 * Collect all .md output files from prior rounds (excluding round notes and prompt files).
 */
function collectPriorOutputPaths(
  outputDir: string,
  rounds: RoundManifest[],
): string[] {
  const paths: string[] = [];
  for (const round of rounds) {
    const roundDir = join(outputDir, `round-${round.round}`);
    try {
      for (const file of readdirSync(roundDir)) {
        if (
          file.endsWith('.md') &&
          file !== 'prompt.md' &&
          file !== 'round-notes.md'
        ) {
          paths.push(join(roundDir, file));
        }
      }
    } catch {
      // round dir may not exist if aborted early
    }
  }
  return paths;
}

/**
 * Default prompt augmentation: append @file references to prior round outputs.
 */
function augmentPromptWithPriorOutputs(
  basePrompt: string,
  priorRoundReportPaths: string[],
): string {
  const cappedPaths = priorRoundReportPaths.slice(-MAX_PRIOR_REPORT_REFS);
  const omittedCount = priorRoundReportPaths.length - cappedPaths.length;
  const refs = cappedPaths.map((p) => `@${p}`).join('\n');
  const capNote =
    omittedCount > 0
      ? `\nOnly the most recent ${MAX_PRIOR_REPORT_REFS} outputs are included to control prompt size (${omittedCount} older output(s) omitted).\n`
      : '';
  return `${basePrompt}

## Prior Round Outputs

The following files contain outputs from previous rounds. Use them to improve quality, not just avoid duplicates.

${capNote}

Round instructions:
- Do not repeat the same finding unless you add meaningful new evidence.
- Challenge prior findings: try to invalidate, narrow, or refine high-impact claims.
- Treat prior findings as leads: follow adjacent code paths, shared utilities, and similar patterns.
- For any finding that overlaps prior rounds, clearly label status as confirmed, refined, invalidated, or duplicate and explain what is new.

${refs}
`;
}
