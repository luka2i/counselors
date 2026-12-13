import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAdapter } from '../adapters/index.js';
import type { Config, ReadOnlyLevel } from '../types.js';
import type { ProgressEvent } from './dispatcher.js';
import { execute } from './executor.js';
import { eligibleToolIds } from './read-only.js';
import { buildToolReport } from './text-utils.js';
import { attemptTimeout, type RetryPolicy, withRetries } from './timing.js';

export interface RepoDiscoveryOptions {
  config: Config;
  readOnlyPolicy?: ReadOnlyLevel;
  retry?: RetryPolicy;
  toolId: string;
  cwd: string;
  target?: string;
  onProgress?: (event: ProgressEvent) => void;
}

export interface RepoDiscoveryResult {
  repoContext: string;
}

/**
 * Phase 1: Run one tool to scan the repo and produce a freeform repo context string.
 * The discovery prompt is lightweight — it asks the agent to identify the main tech
 * stack(s) and main modules/directories.
 */
export async function runRepoDiscovery(
  options: RepoDiscoveryOptions,
): Promise<RepoDiscoveryResult> {
  const { config, toolId, cwd, target, onProgress } = options;

  const toolConfig = config.tools[toolId];
  if (!toolConfig) {
    throw new Error(`Tool "${toolId}" not configured for discovery.`);
  }

  // Recheck dynamic permissions before each phase, even after discovery.
  const policy = options.readOnlyPolicy ?? config.defaults.readOnly;
  const adapter = resolveAdapter(toolId, toolConfig);

  const targetClause = target
    ? `The user wants to focus on: "${target}". Resolve this into concrete directories/files that exist in the project.`
    : 'Analyze the entire project.';

  const prompt = `You are analyzing a software project to understand its structure.

Working directory: ${cwd}

${targetClause}

Identify the following and output them as plain text (no JSON, no markdown fences):

1. **Main tech stack(s)**: Languages, frameworks, and build tools used.
2. **Main modules/directories**: Source code directories worth exploring (not vendor, node_modules, or generated files).

Be concise. This output will be passed to another agent as context for a more detailed task.`;

  const tmpDir = mkdtempSync(join(tmpdir(), 'counselors-discover-'));
  const promptFile = join(tmpDir, 'discover-prompt.md');
  const timeout = toolConfig.timeout ?? config.defaults.timeout;
  let result;
  try {
    writeFileSync(promptFile, prompt, 'utf-8');

    result = await withRetries(
      toolId,
      timeout * 1000,
      options.retry,
      async (remaining, retryDeadline) => {
        eligibleToolIds(config, [toolId], policy);
        const invocation = adapter.buildInvocation({
          prompt,
          promptFilePath: promptFile,
          toolId,
          outputDir: tmpDir,
          readOnlyPolicy: policy === 'enforced' ? 'enforced' : 'bestEffort',
          timeout,
          cwd,
          binary: toolConfig.binary,
          extraFlags: toolConfig.extraFlags,
        });

        const left = attemptTimeout(remaining, retryDeadline);
        if (left === undefined) return;
        return execute(invocation, left, (pid) => {
          onProgress?.({ toolId, event: 'started', pid });
        });
      },
    );
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }

  const report = buildToolReport(toolId, result, adapter);
  onProgress?.({ toolId, event: 'completed', report });

  if (result.timedOut) {
    throw new Error(
      `Discovery timed out after ${timeout}s. Try a simpler target.`,
    );
  }

  if (report.status === 'error') {
    throw new Error(
      `Discovery failed (exit ${result.exitCode}): ${report.error || 'No response'}`,
    );
  }

  const repoContext = result.stdout.trim();
  if (!repoContext) throw new Error('Discovery returned empty output.');
  return { repoContext };
}
