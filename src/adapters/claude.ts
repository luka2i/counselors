import { sanitizePath } from '../constants.js';
import { providerEnv } from '../core/provider-env.js';
import type { Invocation, RunRequest } from '../types.js';
import { BaseAdapter } from './base.js';

export class ClaudeAdapter extends BaseAdapter {
  id = 'claude';
  displayName = 'Claude Code';
  commands = ['claude'];
  installUrl = 'https://docs.anthropic.com/en/docs/claude-code';
  readOnly = { level: 'enforced' as const };
  modelFlag = '--model';
  models = [
    ['default', 'Default (recommended)'],
    ['opus', 'Opus 5.5'],
    ['fable', 'Fable 5.2'],
    ['sonnet', 'Sonnet 5.5'],
    ['haiku', 'Haiku 5.5'],
    ['claude-fable-5-1', 'Fable 5.1'],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
    ['claude-sonnet-5', 'Sonnet 5'],
    ['claude-opus-5', 'Opus 5'],
    ['claude-fable-5', 'Fable 5'],
    ['claude-opus-4-8', 'Opus 4.8'],
    ['claude-opus-4-7', 'Opus 4.7'],
    ['claude-opus-4-6', 'Opus 4.6'],
    ['claude-sonnet-4-6', 'Sonnet 4.6'],
  ].map(([id, name]) => ({
    id,
    name,
    recommended: id === 'default',
    extraFlags: id === 'default' ? [] : ['--model', id],
  }));

  buildInvocation(req: RunRequest): Invocation {
    const instruction = `Read the file at ${sanitizePath(req.promptFilePath)} and follow the instructions within it.`;
    const args = ['-p', '--output-format', 'text'];

    if (req.extraFlags) {
      args.push(...req.extraFlags);
    }

    if (this.isIsolated(req)) {
      args.push('--tools', '', '--strict-mcp-config');
      if (req.minimal) args.push('--safe-mode');
      if (req.council || req.minimal)
        args.push('--disable-slash-commands', '--no-session-persistence');
      return {
        cmd: req.binary ?? 'claude',
        env: providerEnv('claude'),
        args,
        stdin: req.prompt,
        cwd: req.cwd,
      };
    }
    if (req.readOnlyPolicy !== 'none') {
      args.push(
        '--tools',
        'Read,Glob,Grep,WebFetch,WebSearch',
        '--allowedTools',
        'Read,Glob,Grep,WebFetch,WebSearch',
        '--strict-mcp-config',
      );
    }

    args.push(instruction);

    return {
      cmd: req.binary ?? 'claude',
      env: providerEnv('claude'),
      args,
      cwd: req.cwd,
    };
  }
}
