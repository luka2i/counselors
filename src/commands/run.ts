import { resolve } from 'node:path';
import type { Command } from 'commander';
import { prepareComparison, saveReview } from '../core/comparison.js';
import { dispatch } from '../core/dispatcher.js';
import { describeBranch } from '../core/git-diff.js';
import {
  type MinimalOptions,
  minimalFlags,
  prepareMinimal,
} from '../core/minimal.js';
import { generateSlug, promptDigest } from '../core/prompt-builder.js';
import { eligibleToolIds } from '../core/read-only.js';
import { synthesize } from '../core/synthesis.js';
import { parseRetries } from '../core/timing.js';
import type { RunManifest, ToolReport } from '../types.js';
import { info } from '../ui/logger.js';
import { formatDryRun } from '../ui/output.js';
import { createReporter } from '../ui/reporter.js';
import {
  buildDryRunInvocations,
  createOutputDir,
  getPromptLabel,
  resolvePrompt,
  resolveReadOnlyPolicy,
  resolveTools,
} from './_run-shared.js';

export function registerRunCommand(program: Command): void {
  minimalFlags(program.command('run [prompt]'))
    .description('Dispatch prompt to configured AI tools in parallel')
    .option('-f, --file <path>', 'Use a pre-built prompt file (no wrapping)')
    .option('-t, --tools <tools>', 'Comma-separated list of tools to use')
    .option(
      '-g, --group <groups>',
      'Comma-separated group name(s) to run (expands to tool IDs)',
    )
    .option(
      '--context <paths>',
      'Gather context from paths (comma-separated, or "." for git diff)',
    )
    .option('--diff <mode>', 'Include a working or branch diff')
    .option(
      '--base <ref>',
      'Compare committed changes since the merge base with this local ref (--diff branch)',
    )
    .option(
      '--retries <count>',
      'Retry transient failures up to 3 times per tool (default: 0)',
    )
    .option(
      '--retry-delay <duration>',
      'Initial retry delay, e.g. 2s (doubles up to 60s)',
    )
    .option(
      '--synthesize <profile>',
      'Send successful response excerpts to this profile for one final comparison',
    )
    .option('--read-only <level>', 'Read-only policy: strict, best-effort, off')
    .option('--dry-run', 'Show what would be dispatched without running')
    .option('--json', 'Output manifest as JSON')
    .option('-o, --output-dir <dir>', 'Base output directory')
    .action(
      async (
        promptArg: string | undefined,
        opts: MinimalOptions & {
          file?: string;
          tools?: string;
          group?: string;
          context?: string;
          diff?: string;
          base?: string;
          readOnly?: string;
          synthesize?: string;
          retries?: string;
          retryDelay?: string;
          dryRun?: boolean;
          json?: boolean;
          outputDir?: string;
        },
      ) => {
        const cwd = process.cwd();

        const retry = parseRetries(opts);
        // Resolve tools
        const resolved = await resolveTools(opts, cwd);
        if (!resolved) return;

        // Resolve read-only policy
        const readOnlyPolicy = resolveReadOnlyPolicy(
          opts.readOnly,
          resolved.config,
          opts.minimal || opts.minimalStrict,
        );
        if (!readOnlyPolicy) return;

        const toolIds = eligibleToolIds(
          resolved.config,
          resolved.toolIds,
          readOnlyPolicy,
        );

        const { minimal, config: prepared } = prepareMinimal(
          resolved.config,
          [
            ...(opts.minimalStrict ? resolved.toolIds : toolIds),
            opts.synthesize,
          ],
          opts,
        );
        const comparison = prepareComparison(
          opts.synthesize,
          prepared,
          toolIds,
          readOnlyPolicy,
          Boolean(minimal),
        );
        const config = comparison?.config ?? prepared;

        // Resolve prompt
        const prompt = await resolvePrompt(
          promptArg,
          { ...opts, minimal: Boolean(minimal) },
          cwd,
          config,
        );
        if (!prompt) return;
        let { promptContent, promptSource, slug } = prompt;
        if (!slug) slug = generateSlug('run');

        // Dry run — no filesystem side effects
        if (opts.dryRun) {
          const baseDir = opts.outputDir || config.defaults.outputDir;
          const dryOutputDir = resolve(cwd, baseDir, slug);
          const invocations = buildDryRunInvocations(
            config,
            toolIds,
            promptContent,
            dryOutputDir,
            readOnlyPolicy,
            cwd,
            Boolean(minimal),
          );
          info(formatDryRun(invocations));
          if (comparison) info(comparison.description);
          if (prompt.branchDiff) info(describeBranch(prompt.branchDiff));
          if (retry.retries)
            info(
              `  Retries: ${retry.retries}, initial delay: ${retry.delayMs}ms`,
            );
          return;
        }

        if (comparison) process.stderr.write(`  ${comparison.description}\n`);
        // Create output directory
        const { outputDir, promptFilePath } = createOutputDir(
          opts,
          slug,
          promptContent,
          cwd,
          config,
        );

        const promptLabel = getPromptLabel(promptArg, opts.file);

        // Dispatch (single-shot)
        const reporter = createReporter();
        reporter.executionStarted(outputDir, toolIds);

        let reports: ToolReport[];
        try {
          reports = await dispatch({
            minimal: Boolean(minimal),
            onReportText: comparison?.capture,
            retry,
            config,
            toolIds,
            promptFilePath,
            promptContent,
            outputDir,
            readOnlyPolicy,
            cwd,
            onProgress: (event) => {
              if (event.event === 'started')
                reporter.toolStarted(event.toolId, event.pid);
              if (event.event === 'completed')
                reporter.toolCompleted(event.toolId, event.report!);
            },
          });
        } finally {
          reporter.executionFinished();
        }

        // Build manifest
        const manifest: RunManifest = {
          minimal,
          timestamp: new Date().toISOString(),
          slug,
          prompt: promptLabel,
          promptSha256: promptDigest(promptContent),
          promptSource,
          readOnlyPolicy,
          branchDiff: prompt.branchDiff,
          tools: reports,
        };

        await saveReview(
          manifest,
          outputDir,
          synthesize(manifest, outputDir),
          comparison,
          retry,
        );

        // Output
        reporter.printSummary(manifest, { json: opts.json });
      },
    );
}
