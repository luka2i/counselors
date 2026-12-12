import { sanitizePath } from '../constants.js';
import {
  getBinaryVersion,
  grokAlias,
  grokProtocol,
} from '../core/discovery.js';
import type {
  ExecResult,
  Invocation,
  RunRequest,
  ToolReport,
} from '../types.js';
import { ReviewAgent } from './review-agent.js';

export class GrokAdapter extends ReviewAgent {
  id = 'grok';
  displayName = 'Grok Build';
  commands = ['grok', 'agent', 'cursor-agent'];
  installUrl = 'https://docs.grok.com/build/overview';
  models = [
    {
      id: 'default',
      compoundId: 'grok-default',
      name: 'Grok Build default model',
      recommended: true,
    },
  ];

  constructor(private readonly preview?: 'cursor') {
    super();
    if (preview) this.allowedFlags = ['--model'];
  }

  buildInvocation(req: RunRequest): Invocation {
    const cmd = req.binary ?? 'grok';
    const flags = this.flags(req);
    const alias = grokAlias(cmd);
    // Recheck saved aliases. Installers can repoint them between setup and use.
    if (alias) {
      const protocol = grokProtocol(
        cmd,
        getBinaryVersion(cmd),
        this.preview === 'cursor',
      );
      if (req.minimal && protocol === 'legacy-cursor')
        throw new Error('Minimal mode requires unified Grok Build.');
      if (protocol === 'legacy-cursor')
        return this.legacyInvocation(req, flags);
      if (!protocol)
        throw new Error(
          `Cannot verify ${alias} as unified Grok Build. Check ${alias} --version or configure grok.`,
        );
    }
    const args = [...flags, '--output-format', 'plain'];
    const isolated = this.isIsolated(req);
    if (req.readOnlyPolicy !== 'none' || isolated) {
      args.push(
        '--sandbox',
        'read-only',
        '--tools',
        isolated ? '' : 'Read,Grep,Glob',
        '--deny',
        'Edit',
        '--deny',
        'Write',
      );
    }
    if (req.council || req.minimal) args.push('--no-memory');
    if (req.minimal) args.push('--verbatim');
    if (isolated) {
      // Start with an empty built-in allowlist. Permission rules use a
      // different namespace from the IDs accepted by --disallowed-tools.
      args.push('--disable-web-search', '--no-subagents');
      for (const rule of ['Read', 'Grep', 'Bash', 'MCPTool(*)'])
        args.push('--deny', rule);
    }
    if (req.promptFilePath) {
      args.push('--prompt-file', req.promptFilePath);
    } else {
      args.push('-p', req.prompt);
    }
    return {
      cmd,
      args,
      cwd: req.cwd,
      env:
        req.minimal || process.env.XAI_API_KEY
          ? {
              ...(process.env.XAI_API_KEY && {
                XAI_API_KEY: process.env.XAI_API_KEY,
              }),
              ...(req.minimal && {
                GROK_CLAUDE_SKILLS_ENABLED: '0',
                GROK_CURSOR_SKILLS_ENABLED: '0',
                GROK_CLAUDE_HOOKS_ENABLED: '0',
                GROK_CURSOR_HOOKS_ENABLED: '0',
                GROK_CLAUDE_MCPS_ENABLED: '0',
                GROK_CURSOR_MCPS_ENABLED: '0',
                GROK_CLAUDE_RULES_ENABLED: '0',
                GROK_CURSOR_RULES_ENABLED: '0',
                GROK_CLAUDE_AGENTS_ENABLED: '0',
                GROK_CURSOR_AGENTS_ENABLED: '0',
              }),
            }
          : undefined,
    };
  }

  // Compatibility only for saved preview profiles using the old cursor-agent.
  // New installs always use the Grok Build protocol.
  private legacyInvocation(req: RunRequest, flags: string[]): Invocation {
    const args = ['--print', '--output-format', 'text', ...flags];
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

  parseResult(result: ExecResult): Partial<ToolReport> {
    const parsed = super.parseResult(result);
    if (
      this.preview &&
      parsed.status === 'error' &&
      /authentication required|not authenticated/i.test(result.stderr)
    ) {
      return {
        ...parsed,
        error:
          'Check the saved Cursor profile or add Grok Build with counselors tools add grok.',
      };
    }
    return parsed;
  }
}
