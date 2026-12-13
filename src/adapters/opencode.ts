import { providerEnv } from '../core/provider-env.js';
import type {
  ExecResult,
  Invocation,
  RunRequest,
  ToolReport,
} from '../types.js';
import { ReviewAgent } from './review-agent.js';

// Adapted from Mark Jaquith's OpenCode permission rules. No shell, edits,
// network tools, subagents or automatic permission approvals.
const permissions = JSON.stringify({
  '*': 'deny',
  read: { '*': 'allow', '*.env': 'deny', '*.env.*': 'deny' },
  glob: 'allow',
  grep: 'allow',
  list: 'allow',
  bash: 'deny',
  edit: 'deny',
  external_directory: 'deny',
});

// Normalize model selectors before flag validation, help probes and key routing.
export function openCodeFlags(flags: string[]) {
  let selected = false;
  return flags.flatMap((flag) => {
    const match = /^(--model|-m)(?:=([\s\S]*))?$/.exec(flag);
    if (!match) return [flag];
    if (selected) throw new Error('OpenCode accepts only one model selector.');
    selected = true;
    return match[2] === undefined ? [flag] : [match[1], match[2]];
  });
}

export class OpenCodeAdapter extends ReviewAgent {
  id = 'opencode';
  displayName = 'OpenCode';
  commands = ['opencode'];
  protected readonly allowedFlags = ['--model', '-m', '--variant'];
  installUrl = 'https://opencode.ai/docs/';

  parseResult(result: ExecResult): Partial<ToolReport> {
    const parsed = super.parseResult(result);
    if (
      parsed.status === 'error' &&
      /unrecognized flag: --pure|unknown (?:argument|option): (?:--)?pure/i.test(
        result.stderr,
      )
    ) {
      return {
        ...parsed,
        error:
          'This adapter requires OpenCode 1.x with --pure support. Check opencode run --help.',
      };
    }
    return parsed;
  }

  validateRestrictedFlags(flags: string[]) {
    super.validateRestrictedFlags(openCodeFlags(flags));
  }

  buildInvocation(req: RunRequest): Invocation {
    const flags = openCodeFlags(this.flags(req));
    const index = flags.findIndex(
      (flag) => flag === '-m' || flag === '--model',
    );
    const model = index >= 0 ? flags[index + 1] : undefined;
    const provider = model?.split('/')[0] ?? '';
    const env = ['anthropic', 'openai', 'google'].includes(provider)
      ? providerEnv(provider)
      : {};
    const restricted = req.readOnlyPolicy !== 'none' || !req.promptFilePath;
    if (this.isIsolated(req))
      env.OPENCODE_PERMISSION = JSON.stringify({ '*': 'deny' });
    else if (restricted) env.OPENCODE_PERMISSION = permissions;
    return {
      cmd: req.binary ?? 'opencode',
      args: ['run', '--pure', ...flags],
      stdin: req.prompt,
      cwd: req.cwd,
      env: Object.keys(env).length ? env : undefined,
    };
  }
}
