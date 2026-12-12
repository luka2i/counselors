import { sanitizePath } from '../constants.js';
import type { Invocation, RunRequest } from '../types.js';
import { BaseAdapter } from './base.js';

export class CodexAdapter extends BaseAdapter {
  id = 'codex';
  displayName = 'OpenAI Codex';
  commands = ['codex'];
  installUrl = 'https://github.com/openai/codex';
  readOnly = { level: 'enforced' as const };
  models = [
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.1-terra',
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-luna',
  ].map((id) => ({
    id,
    name: id,
    recommended: id === 'gpt-6.2-sol',
    extraFlags: ['-m', id],
  }));

  buildInvocation(req: RunRequest): Invocation {
    const instruction = `Read the file at ${sanitizePath(req.promptFilePath)} and follow the instructions within it.`;
    const args = ['exec'];

    if (req.readOnlyPolicy !== 'none') {
      args.push('--sandbox', 'read-only');
    }

    const local = req.extraFlags?.includes('--oss');
    args.push(
      '-c',
      local || req.synthesis ? 'web_search=disabled' : 'web_search=live',
      '--skip-git-repo-check',
    );

    if (req.extraFlags) {
      args.push(...req.extraFlags);
    }

    if (local || req.synthesis) {
      // Local models receive the prompt directly and can use Codex tools for repository context.
      args.push('-');
      return {
        cmd: req.binary ?? 'codex',
        args,
        stdin: req.prompt,
        cwd: req.cwd,
      };
    }
    args.push(instruction);

    return { cmd: req.binary ?? 'codex', args, cwd: req.cwd };
  }
}
