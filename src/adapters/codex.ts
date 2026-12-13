import { sanitizePath } from '../constants.js';
import { providerEnv } from '../core/provider-env.js';
import type { Invocation, RunRequest } from '../types.js';
import { BaseAdapter } from './base.js';

export class CodexAdapter extends BaseAdapter {
  constructor(private readonly ollamaHost?: string) {
    super();
  }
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
    const isolated = this.isIsolated(req);
    const instruction = `Read the file at ${sanitizePath(req.promptFilePath)} and follow the instructions within it.`;
    const args = ['exec'];

    if (req.readOnlyPolicy !== 'none') {
      args.push('--sandbox', 'read-only');
    }

    const local = req.extraFlags?.includes('--oss');
    args.push(
      '-c',
      local || isolated ? 'web_search=disabled' : 'web_search=live',
      '--skip-git-repo-check',
    );

    if (req.extraFlags) {
      args.push(...req.extraFlags);
    }

    if (req.council || req.minimal) args.push('--ephemeral');
    if (req.minimal) {
      if (!req.extraFlags?.includes('--ignore-user-config'))
        args.push('--ignore-user-config');
      args.push(
        '--enable',
        'skip_host_skill_discovery',
        '--enable',
        'omit_skill_descriptions',
        '-c',
        'skills.bundled.enabled=false',
        '-c',
        'skills.include_instructions=false',
        '-c',
        'project_doc_max_bytes=0',
        '--disable',
        'skill_mcp_dependency_install',
      );
    }
    if (isolated) {
      for (const feature of ['shell_tool', 'unified_exec', 'apps', 'plugins']) {
        args.push('--disable', feature);
      }
    }
    if (local || isolated) {
      // Local and comparison requests receive the prompt directly.
      args.push('-');
      return {
        cmd: req.binary ?? 'codex',
        args,
        stdin: req.prompt,
        env: {
          ...providerEnv('codex', { probe: local }),
          ...(local && this.ollamaHost
            ? { CODEX_OSS_BASE_URL: `${this.ollamaHost}/v1` }
            : {}),
        },
        cwd: req.cwd,
      };
    }
    args.push(instruction);

    return {
      cmd: req.binary ?? 'codex',
      env: providerEnv('codex'),
      args,
      cwd: req.cwd,
    };
  }
}
