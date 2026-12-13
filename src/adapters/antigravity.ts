import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sanitizePath } from '../constants.js';
import { providerEnv } from '../core/provider-env.js';
import type {
  ExecResult,
  Invocation,
  ReadOnlyLevel,
  RunRequest,
  ToolConfig,
  ToolReport,
} from '../types.js';
import { BaseAdapter } from './base.js';

export const ANTIGRAVITY_SETTINGS_FILE = join(
  homedir(),
  '.gemini',
  'antigravity-cli',
  'settings.json',
);

const READ_ONLY_RULE = 'read_file(*)';
const DENIED_STDERR_MARKER = 'jetski: no output produced';
// Guards the forwarded-stderr error message (see parseResult) against a
// pathological future agy version emitting something far longer than its
// current short, single-line denial messages.
const MAX_FORWARDED_STDERR_LENGTH = 500;
function readAntigravitySettingsRaw(): Record<string, unknown> | undefined {
  if (!existsSync(ANTIGRAVITY_SETTINGS_FILE)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(ANTIGRAVITY_SETTINGS_FILE, 'utf-8'));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  return parsed as Record<string, unknown>;
}

/** agy exits 0 even when headless mode auto-denies a tool permission. */
export function isAntigravityPermissionDenied(stderr: string): boolean {
  return stderr.includes(DENIED_STDERR_MARKER);
}

export class AntigravityAdapter extends BaseAdapter {
  id = 'antigravity';
  displayName = 'Antigravity CLI';
  commands = ['agy'];
  installUrl = 'https://antigravity.google/docs/cli/install';
  readOnly = { level: 'enforced' as const };
  modelFlag = '--model';
  models = [
    {
      id: 'default',
      compoundId: 'antigravity-default',
      name: 'Antigravity CLI default model',
      recommended: true,
    },
  ];

  getEffectiveReadOnlyLevel(_toolConfig: ToolConfig): ReadOnlyLevel {
    const settings = readAntigravitySettingsRaw();
    if (settings === undefined) return 'bestEffort';
    const permissions = settings.permissions;
    if (permissions === undefined) return this.readOnly.level;
    if (
      !permissions ||
      typeof permissions !== 'object' ||
      Array.isArray(permissions)
    )
      return 'bestEffort';
    const allow = (permissions as { allow?: unknown }).allow;
    if (allow === undefined) return this.readOnly.level;
    return Array.isArray(allow) &&
      allow.every(
        (rule) => typeof rule === 'string' && /^read_file\(.+\)$/.test(rule),
      )
      ? this.readOnly.level
      : 'bestEffort';
  }

  buildInvocation(req: RunRequest): Invocation {
    const isolated = this.isIsolated(req);
    const instruction = `Read the file at ${sanitizePath(req.promptFilePath)} and follow the instructions within it.`;
    const args: string[] = [];

    const restricted = req.readOnlyPolicy !== 'none';
    if (restricted) args.push('--sandbox');
    args.push(
      '--settings',
      JSON.stringify({
        permissions: {
          allow: isolated
            ? [`read_file(${req.promptFilePath})`]
            : [READ_ONLY_RULE],
          // The unsandboxed rule requires a Business or Enterprise plan.
          // Deny commands directly and keep the session sandbox enabled.
          ...(restricted ? { deny: ['write_file(*)', 'command(*)'] } : {}),
        },
      }),
    );

    // Headless mode otherwise resolves "current directory" to agy's own
    // scratch dir rather than req.cwd, so this fixes path resolution for
    // the repo under review (not a read-permission grant on its own).
    args.push('--add-dir', req.cwd);

    // agy's own --print-timeout defaults to 5 minutes and silently caps
    // the run there regardless of counselors' configured timeout — set it
    // past req.timeout so counselors' own executor timeout fires first and
    // the run is classified as 'timeout', not a generic 'error'.
    args.push('--print-timeout', `${req.timeout + 60}s`);

    if (req.extraFlags) {
      args.push(...req.extraFlags);
    }

    if (isolated) args.push('--disable-slash-commands');
    args.push('-p', instruction);

    return {
      cmd: req.binary ?? 'agy',
      env: providerEnv('antigravity'),
      args,
      cwd: req.cwd,
    };
  }

  parseResult(result: ExecResult): Partial<ToolReport> {
    const base = super.parseResult(result);

    // agy exits 0 on a denied headless permission, so an empty response on
    // a "successful" exit is itself the failure signal — more robust than
    // matching the denial marker text alone, which could drift across agy
    // versions. The marker only enriches the message when it's present.
    const emptyOnCleanExit =
      !result.timedOut && result.exitCode === 0 && result.stdout.trim() === '';

    if (emptyOnCleanExit) {
      // agy's own stderr already names the exact permission that was
      // denied (read_file / command / unsandboxed / write_file / ...) and
      // the exact allow-rule syntax to grant it — forward it verbatim
      // instead of guessing. A previous version of this message assumed
      // every denial was the baseline read_file(*) grant, which was
      // actively misleading for e.g. a `command(...)` or `unsandboxed(...)`
      // denial (needed for things like `git diff`/`git log` during a
      // review) and sent users chasing the wrong fix.
      //
      // ANSI is already stripped from result.stderr upstream by
      // executor.ts, so only length needs guarding here — agy's real
      // denial messages run well under this, but nothing guarantees a
      // future agy version keeps it that short.
      const rawStderr = result.stderr.trim();
      const stderrForMessage =
        rawStderr.length > MAX_FORWARDED_STDERR_LENGTH
          ? `${rawStderr.slice(0, MAX_FORWARDED_STDERR_LENGTH)}… (truncated)`
          : rawStderr;
      return {
        ...base,
        status: 'error',
        error: isAntigravityPermissionDenied(result.stderr)
          ? `agy denied a tool permission in headless mode (settings file: ${ANTIGRAVITY_SETTINGS_FILE}): ${stderrForMessage}`
          : 'agy exited cleanly but produced no output.',
      };
    }

    return base;
  }
}
