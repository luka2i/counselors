import { providerEnv } from '../core/provider-env.js';
import type { Invocation, RunRequest } from '../types.js';
import { BaseAdapter } from './base.js';

export class GeminiAdapter extends BaseAdapter {
  id = 'gemini';
  displayName = 'Gemini CLI';
  commands = ['gemini'];
  installUrl = 'https://github.com/google-gemini/gemini-cli';
  readOnly = { level: 'enforced' as const };
  models = [
    'gemini-3.8-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.1-pro-preview',
    'gemini-3.1-pro-preview-customtools',
    'gemini-3-pro-preview',
    'gemini-3-flash-preview',
    'gemini-3-flash',
    'gemini-2.5-pro',
    'gemma-4-31b-it',
    'gemma-4-26b-a4b-it',
  ].map((id) => ({ id, name: id, extraFlags: ['-m', id] }));

  buildInvocation(req: RunRequest): Invocation {
    const args = ['-p', ''];

    if (req.extraFlags) {
      args.push(...req.extraFlags);
    }

    if (this.isIsolated(req)) {
      args.push('--extensions', '', '--policy', './comparison.toml');
      if (req.minimal) args.push('--allowed-mcp-server-names', '');
    } else if (req.readOnlyPolicy !== 'none') {
      args.push(
        '--extensions',
        '',
        '--allowed-tools',
        'read_file',
        'list_directory',
        'search_file_content',
        'glob',
        'google_web_search',
        'codebase_investigator',
      );
    }

    args.push('--output-format', 'text');

    // Gemini CLI includes tool-use narration ("I will read...", "I will list...")
    // in its headless text output. Append an instruction to suppress it.
    const prompt =
      req.prompt +
      '\n\nIMPORTANT: Do not narrate your tool usage, internal planning, or chain of thought. Start your response directly with your analysis. Do not prefix your response with lines like "I will read..." or "I will list...".';

    return {
      cmd: req.binary ?? 'gemini',
      env: providerEnv('gemini'),
      args,
      stdin: this.isIsolated(req) ? req.prompt : prompt,
      cwd: req.cwd,
    };
  }
}
