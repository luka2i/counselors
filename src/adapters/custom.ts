import { sanitizePath } from '../constants.js';
import { nativeProvider } from '../core/model-catalog.js';
import { providerEnv } from '../core/provider-env.js';
import type {
  Invocation,
  ReadOnlyLevel,
  RunRequest,
  ToolConfig,
} from '../types.js';
import { BaseAdapter } from './base.js';

export class CustomAdapter extends BaseAdapter {
  id: string;
  displayName: string;
  commands: string[];
  installUrl = '';
  readOnly: { level: ReadOnlyLevel };
  models: { id: string; name: string; recommended?: boolean }[] = [];

  private config: ToolConfig;

  constructor(id: string, config: ToolConfig) {
    super();
    this.id = id;
    this.displayName = id;
    this.commands = [config.binary];
    this.readOnly = { level: config.readOnly.level };
    this.config = config;
  }

  buildInvocation(req: RunRequest): Invocation {
    const args: string[] = [];

    if (req.extraFlags) {
      args.push(...req.extraFlags);
    }

    // Add read-only flags if applicable
    if (req.readOnlyPolicy !== 'none' && this.config.readOnly.flags) {
      args.push(...this.config.readOnly.flags);
    }

    const cmd = req.binary ?? this.config.binary;
    const env = providerEnv(nativeProvider(this.config) ?? 'custom', {
      passEnv: this.config.passEnv,
    });

    if (this.config.stdin === true) {
      const host = this.config.ollamaHost;
      return {
        cmd,
        args,
        stdin: req.prompt,
        cwd: req.cwd,
        env: { ...env, ...(host && { OLLAMA_HOST: host }) },
      };
    }

    const instruction = `Read the file at ${sanitizePath(req.promptFilePath)} and follow the instructions within it.`;
    args.push(instruction);

    return { cmd, args, env, cwd: req.cwd };
  }
}
