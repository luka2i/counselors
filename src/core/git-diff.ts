import { spawnSync } from 'node:child_process';
import type { BranchDiff } from '../types.js';

function git(cwd: string, args: string[], maxBuffer: number) {
  return spawnSync(
    'git',
    [
      '--no-pager',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.warnAmbiguousRefs=true',
      ...args,
    ],
    {
      cwd,
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10_000,
      killSignal: 'SIGKILL',
      windowsHide: true,
      maxBuffer,
    },
  );
}

function commit(cwd: string, args: string[], message: string) {
  const result = git(cwd, args, 4096);
  const sha = result.stdout?.toString('utf8').trim();
  if (
    result.status !== 0 ||
    result.stderr?.length ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)
  )
    throw new Error(message);
  return sha;
}

export function resolveBranch(cwd: string, base: string): BranchDiff {
  // Accept plain refs and object IDs, never revision expressions or options.
  if (
    !/^[\p{L}\p{N}_][\p{L}\p{N}._/+-]{0,255}$/u.test(base) ||
    base.includes('..')
  )
    throw new Error('Invalid --base. Use a branch, tag or commit ID.');
  const resolve = (ref: string) =>
    commit(
      cwd,
      ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`],
      `Cannot resolve ${ref} to an unambiguous local commit. Check the repository and ref.`,
    );
  const baseCommit = resolve(base);
  const head = resolve('HEAD');
  const mergeBase = commit(
    cwd,
    ['merge-base', baseCommit, head],
    'No merge base found. Check for unrelated or shallow history.',
  );
  return { base, baseCommit, head, mergeBase, truncated: false };
}

export function describeBranch(review: BranchDiff): string {
  return `Branch diff against ${review.base} (${review.baseCommit}), merge base ${review.mergeBase} to HEAD ${review.head}${review.truncated ? ' [truncated]' : ''}`;
}

export function readDiff(
  cwd: string,
  maxBytes: number,
  branch?: BranchDiff,
): string {
  const ranges = branch
    ? [[branch.mergeBase, branch.head]]
    : [['--staged'], []];
  const chunks: string[] = [];
  let remaining = maxBytes;
  for (const range of ranges) {
    if (remaining <= 0) break;
    const result = git(
      cwd,
      [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        ...(branch ? ['--no-relative'] : []),
        '--submodule=short',
        ...range,
        '--',
      ],
      remaining + 4,
    );
    // Node keeps the prefix when a child exceeds maxBuffer. Never treat
    // arbitrary Git failures as a partial or empty branch comparison.
    if (
      (result.error as NodeJS.ErrnoException | undefined)?.code !== 'ENOBUFS' &&
      (result.error || result.status !== 0)
    ) {
      if (branch) throw new Error('Cannot read the requested branch diff.');
      return '';
    }
    if (!result.stdout?.length) continue;
    chunks.push(result.stdout.toString('utf8'));
    remaining -= result.stdout.length;
  }
  const diff = chunks.join('\n');
  if (branch && !diff)
    throw new Error(
      'No committed changes since the merge base. Check --base or use --diff working.',
    );
  return diff;
}
