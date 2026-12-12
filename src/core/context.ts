import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_MAX_CONTEXT_KB } from '../constants.js';
import type { BranchDiff } from '../types.js';
import { debug, warn } from '../ui/logger.js';
import {
  branchOverview,
  describeBranch,
  readDiff,
  resolveBranch,
} from './git-diff.js';

/** Return a fence delimiter that doesn't conflict with the content. */
function safeFence(content: string): string {
  let longest = 2;
  for (const [ticks] of content.matchAll(/`+/g))
    longest = Math.max(longest, ticks.length);
  return '`'.repeat(longest + 1);
}

/** Truncate a string to at most maxBytes of valid UTF-8 without splitting multi-byte characters. */
export function truncateUtf8(str: string, maxBytes: number): string {
  const buf = Buffer.from(str);
  if (buf.length <= maxBytes) return str;
  let end = maxBytes;
  // Skip continuation bytes (10xxxxxx)
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  // If we're on a multi-byte lead byte, check if the full sequence fits
  if (end > 0) {
    const lead = buf[end - 1]!;
    const seqLen =
      (lead & 0xe0) === 0xc0
        ? 2
        : (lead & 0xf0) === 0xe0
          ? 3
          : (lead & 0xf8) === 0xf0
            ? 4
            : 1;
    if (end - 1 + seqLen > maxBytes) end--;
  }
  return buf.subarray(0, end).toString('utf-8');
}

export interface ContextOptions {
  context?: string;
  diff?: string;
  base?: string;
}

export function reviewContext(
  cwd: string,
  opts: ContextOptions,
  maxKb: number,
): { text?: string; branchDiff?: BranchDiff } {
  if (
    opts.diff !== undefined &&
    opts.diff !== 'working' &&
    opts.diff !== 'branch'
  )
    throw new Error('--diff must be working or branch.');
  if (opts.base !== undefined && opts.diff !== 'branch')
    throw new Error('--base requires --diff branch.');
  if (opts.diff === 'branch' && !opts.base)
    throw new Error('--diff branch requires an explicit --base.');
  if (!opts.context && !opts.diff) return {};
  const paths =
    opts.context && opts.context !== '.' ? opts.context.split(',') : [];
  const branchDiff = opts.base ? resolveBranch(cwd, opts.base) : undefined;
  const text = gatherContext(cwd, paths, maxKb, branchDiff);
  return { text, branchDiff };
}

/**
 * Gather context from git diff and specified files.
 */
export function gatherContext(
  cwd: string,
  paths: string[],
  maxKb: number = DEFAULT_MAX_CONTEXT_KB,
  branch?: BranchDiff,
): string {
  const parts: string[] = [];
  let totalBytes = 0;
  const maxBytes = Math.max(0, Math.floor(Math.min(maxKb, 10 * 1024) * 1024));

  // Read specified files first (user-requested content gets priority)
  if (paths.length > 0) {
    parts.push('### Files Referenced', '');

    for (const p of paths) {
      if (totalBytes >= maxBytes) {
        debug(`Context limit reached (${maxKb}KB), skipping remaining files`);
        break;
      }

      const fullPath = resolve(cwd, p);
      try {
        const stat = statSync(fullPath);
        if (!stat.isFile()) continue;
        if (stat.size > maxBytes - totalBytes) {
          debug(`Skipping ${p} — too large (${stat.size} bytes)`);
          continue;
        }

        const content = readFileSync(fullPath, 'utf-8');
        const fence = safeFence(content);
        parts.push(`#### ${p}`, '', fence, content, fence, '');
        totalBytes += Buffer.byteLength(content);
      } catch {
        debug(`Could not read ${p}`);
      }
    }
  }

  const remaining = maxBytes - totalBytes;
  if (branch && remaining <= 0)
    throw new Error(
      'No context budget left for the branch diff. Reduce --context files or increase maxContextKb.',
    );
  if (remaining > 0) {
    const diff = readDiff(cwd, remaining, branch);
    if (diff) {
      const truncated = Buffer.byteLength(diff) > remaining;
      let overview = '';
      if (truncated && branch) {
        warn(
          `Branch diff truncated to ${remaining} bytes. Increase maxContextKb or narrow the review before relying on it.`,
        );
        const stat = branchOverview(cwd, branch);
        if (stat && Buffer.byteLength(stat) + 2 < remaining / 4)
          overview = `${stat}\n\n`;
      }
      const body = truncated
        ? overview + truncateUtf8(diff, remaining - Buffer.byteLength(overview))
        : diff;
      const fence = safeFence(body);
      if (branch) branch.truncated = truncated;
      const heading = branch
        ? describeBranch(branch)
        : `Recent Changes (Git Diff)${truncated ? ' [truncated]' : ''}`;
      parts.push(`### ${heading}`, '', `${fence}diff`, body, fence, '');
    }
  }
  return parts.join('\n');
}
