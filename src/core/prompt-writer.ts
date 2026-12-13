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

export interface PromptWriterOptions {
  config: Config;
  readOnlyPolicy?: ReadOnlyLevel;
  retry?: RetryPolicy;
  toolId: string;
  cwd: string;
  userInput: string;
  presetDescription: string;
  repoContext: string;
  onProgress?: (event: ProgressEvent) => void;
}

export interface PromptWriterResult {
  generatedPrompt: string;
}

/**
 * Phase 2: Takes user input + preset description + repo context and produces
 * the full execution prompt via an agent. The agent's entire stdout becomes
 * the prompt.
 */
export async function writePrompt(
  options: PromptWriterOptions,
): Promise<PromptWriterResult> {
  const {
    config,
    toolId,
    cwd,
    userInput,
    presetDescription,
    repoContext,
    onProgress,
  } = options;

  const toolConfig = config.tools[toolId];
  if (!toolConfig) {
    throw new Error(`Tool "${toolId}" not configured for prompt writing.`);
  }

  // Recheck dynamic permissions before each phase, even after discovery.
  const policy = options.readOnlyPolicy ?? config.defaults.readOnly;
  const adapter = resolveAdapter(toolId, toolConfig);

  const prompt = `You are a prompt-writing agent. Your job is to write a detailed prompt that other AI coding agents will follow to analyze a software project.

## User's Focus
${userInput}

## Preset Description
${presetDescription}

## Repository Context
${repoContext}

## Your Task
Write a comprehensive, self-contained prompt that instructs AI coding agents to perform the analysis described above. The prompt should:

1. Clearly state the objective based on the preset description and user's focus area
2. Reference specific directories and technologies from the repository context
3. Be detailed enough that agents can work independently without further clarification
4. Include what to look for and how to structure findings

Output ONLY the prompt text. Do not include any meta-commentary, markdown fences, or explanation — your entire output will be used directly as the prompt.`;

  const tmpDir = mkdtempSync(join(tmpdir(), 'counselors-prompt-writer-'));
  const promptFile = join(tmpDir, 'meta-prompt.md');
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
    throw new Error(`Prompt writing timed out after ${timeout}s.`);
  }

  if (report.status === 'error') {
    throw new Error(
      `Prompt writing failed (exit ${result.exitCode}): ${report.error || 'No response'}`,
    );
  }

  const generatedPrompt = result.stdout.trim();
  if (!generatedPrompt)
    throw new Error('Prompt writing returned empty output.');
  return { generatedPrompt };
}
