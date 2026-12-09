import type {
  ExecResult,
  Invocation,
  RunRequest,
  ToolReport,
} from '../types.js';
import { BaseAdapter } from './base.js';

export class GrokAdapter extends BaseAdapter {
  id = 'grok';
  displayName = 'Grok CLI';
  commands = ['grok'];
  installUrl = 'https://docs.grok.com/build/overview';
  // Grok can load user-installed extensions outside its built-in tool set.
  readOnly = { level: 'bestEffort' as const };
  models = [
    {
      id: 'default',
      compoundId: 'grok-default',
      name: 'Grok CLI default model',
      recommended: true,
    },
  ];

  buildInvocation(req: RunRequest): Invocation {
    const args = [...(req.extraFlags ?? []), '--output-format', 'plain'];
    if (req.readOnlyPolicy !== 'none') {
      args.push(
        '--sandbox',
        'read-only',
        '--tools',
        'Read,Grep,Glob',
        '--deny',
        'Edit',
        '--deny',
        'Write',
      );
    }
    if (req.promptFilePath) {
      args.push('--prompt-file', req.promptFilePath);
    } else {
      args.push('-p', req.prompt);
    }
    return {
      cmd: req.binary ?? 'grok',
      args,
      cwd: req.cwd,
      env: process.env.XAI_API_KEY
        ? { XAI_API_KEY: process.env.XAI_API_KEY }
        : undefined,
    };
  }

  parseResult(result: ExecResult): Partial<ToolReport> {
    const report = super.parseResult(result);
    if (report.status === 'success' && !result.stdout.trim()) {
      return {
        ...report,
        status: 'error',
        error: 'Grok returned an empty response.',
      };
    }
    return report;
  }
}
