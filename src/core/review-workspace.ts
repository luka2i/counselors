import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunRequest } from '../types.js';
import { warn } from '../ui/logger.js';

// Only the current prompt and adapter-specific restrictions belong in this workspace.
function prepareReviewFiles(
  cwd: string,
  adapterId: string,
  promptContent: string,
  minimal = false,
) {
  const promptFilePath = join(cwd, 'prompt.md');
  writeFileSync(promptFilePath, promptContent, {
    flag: 'wx',
    mode: 0o600,
  });
  if (adapterId === 'amp') {
    writeFileSync(
      join(cwd, 'comparison.json'),
      JSON.stringify({
        ...(minimal && {
          'amp.skills.disableClaudeCodeSkills': true,
          'amp.skills.disableGlobalAgentsSkills': true,
        }),
        'amp.tools.disable': ['*'],
        'amp.mcpPermissions': [
          { matches: { command: '*' }, action: 'reject' },
          { matches: { url: '*' }, action: 'reject' },
        ],
      }),
      { flag: 'wx', mode: 0o600 },
    );
  } else if (adapterId === 'gemini') {
    if (minimal) {
      const folder = join(cwd, '.gemini');
      mkdirSync(folder, { mode: 0o700 });
      writeFileSync(
        join(folder, 'settings.json'),
        JSON.stringify({
          skills: { enabled: false },
          hooksConfig: { enabled: false },
        }),
        { flag: 'wx', mode: 0o600 },
      );
    }
    writeFileSync(
      join(cwd, 'comparison.toml'),
      '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n',
      { flag: 'wx', mode: 0o600 },
    );
  }
  return promptFilePath;
}

// A second interrupt or a forced shutdown can skip promise finalizers.
const active = new Set<string>();
process.once('exit', () => {
  for (const dir of active) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      warn('Could not remove a temporary review workspace.');
    }
  }
});

// Keep the output directory separate from the CLI's working directory.
export async function withReviewWorkspace<T>(
  req: Omit<RunRequest, 'cwd' | 'promptFilePath'>,
  adapterId: string,
  run: (request: RunRequest) => Promise<T>,
) {
  const cwd = mkdtempSync(join(tmpdir(), 'counselors-review-'));
  active.add(cwd);
  try {
    const promptFilePath = prepareReviewFiles(
      cwd,
      adapterId,
      req.prompt,
      req.minimal,
    );
    return await run({ ...req, cwd, promptFilePath });
  } finally {
    try {
      rmSync(cwd, { recursive: true, force: true });
      active.delete(cwd);
    } catch {
      warn('Could not remove a temporary review workspace.');
    }
  }
}
