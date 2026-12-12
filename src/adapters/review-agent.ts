import type { ExecResult, RunRequest, ToolReport } from '../types.js';
import { BaseAdapter } from './base.js';

// Provider modes request restrictions. User/project configuration can still
// affect permissions, so these CLIs do not qualify for strict dispatch.
export abstract class ReviewAgent extends BaseAdapter {
  readOnly = { level: 'bestEffort' as const };
  modelFlag = '--model';
  models = [{ id: 'default', name: 'CLI default model', recommended: true }];

  protected allowedFlags?: string[];

  protected flags(req: RunRequest): string[] {
    if (req.readOnlyPolicy === 'enforced')
      throw new Error(`${this.displayName} cannot enforce strict mode.`);
    const flags = req.extraFlags ?? [];
    if (req.readOnlyPolicy !== 'none' || !req.promptFilePath)
      this.validateRestrictedFlags(flags);
    return flags;
  }

  validateRestrictedFlags(flags: string[]): void {
    if (!this.allowedFlags) return;
    for (let i = 0; i < flags.length; i += 2) {
      const value = flags[i + 1];
      if (
        !this.allowedFlags.includes(flags[i]) ||
        !value ||
        !/^\w[\w./:@+-]*(?:\[\w+=[\w.-]+(?:,\w+=[\w.-]+)*\])?$/.test(value)
      ) {
        throw new Error(
          `${this.displayName} only accepts ${this.allowedFlags.join(', ')} and their values during a restricted run.`,
        );
      }
    }
  }

  parseResult(result: ExecResult): Partial<ToolReport> {
    const parsed = super.parseResult(result);
    if (parsed.status === 'success' && !result.stdout.trim()) {
      return {
        ...parsed,
        status: 'error',
        error: `${this.displayName} returned an empty response.`,
      };
    }
    return parsed;
  }
}
