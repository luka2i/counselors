import { sanitizePath } from '../constants.js';
import type {
  ExecResult,
  Invocation,
  RunRequest,
  ToolReport,
} from '../types.js';
import { ReviewAgent } from './review-agent.js';

export class CursorAdapter extends ReviewAgent {
  id = 'cursor';
  displayName = 'Cursor Agent';
  // The generic "agent" command can belong to an unrelated provider.
  commands = ['cursor-agent'];
  protected readonly allowedFlags = ['--model'];
  installUrl = 'https://cursor.com/cli';

  parseResult(result: ExecResult): Partial<ToolReport> {
    const parsed = super.parseResult(result);
    if (
      parsed.status === 'error' &&
      /authentication required|not authenticated/i.test(result.stderr)
    ) {
      return {
        ...parsed,
        error:
          'Cursor Agent needs authentication. Run cursor-agent login or set CURSOR_API_KEY.',
      };
    }
    return parsed;
  }

  buildInvocation(req: RunRequest): Invocation {
    const args = ['--print', '--output-format', 'text', ...this.flags(req)];
    if (req.readOnlyPolicy !== 'none' || !req.promptFilePath) {
      args.push('--mode', 'ask', '--sandbox', 'enabled');
    }
    // Do not grant workspace trust or approve MCP servers on the user's behalf.
    args.push(
      req.promptFilePath
        ? `Read the file at ${sanitizePath(req.promptFilePath)} and follow the instructions within it.`
        : req.prompt,
    );
    return {
      cmd: req.binary ?? 'cursor-agent',
      args,
      cwd: req.cwd,
      env: process.env.CURSOR_API_KEY
        ? { CURSOR_API_KEY: process.env.CURSOR_API_KEY }
        : undefined,
    };
  }
}
