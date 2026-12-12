import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { RUN_MARKER } from '../constants.js';

export type CleanupCandidate = {
  name: string;
  path: string;
  mtimeMs: number;
  dev: number;
  ino: number;
};

const MS = 1;
const SECOND = 1000 * MS;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/**
 * Parse a human-friendly duration into milliseconds.
 *
 * Supported:
 * - "1d", "12h", "30m", "45s", "500ms", "2w"
 * - A bare integer (e.g. "7") is interpreted as days for convenience.
 */
export function parseDurationMs(input: string): number {
  const raw = input.trim();
  if (!raw) throw new Error('Duration cannot be empty.');

  if (/^\d+$/.test(raw)) {
    const days = Number(raw);
    if (!Number.isFinite(days) || days < 0) {
      throw new Error(`Invalid duration "${input}".`);
    }
    return days * DAY;
  }

  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)$/i.exec(raw);
  if (!m) {
    throw new Error(
      `Invalid duration "${input}". Use e.g. "1d", "12h", "30m", "45s".`,
    );
  }

  const value = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid duration "${input}".`);
  }

  const multipliers: Record<string, number> = {
    ms: MS,
    s: SECOND,
    m: MINUTE,
    h: HOUR,
    d: DAY,
    w: WEEK,
  };

  const mult = multipliers[unit];
  if (!mult) throw new Error(`Invalid duration unit in "${input}".`);
  return value * mult;
}

// Older releases did not mark their output. Require a matching generated
// name, prompt and completed manifest before considering a legacy run.
const legacyRun = z.object({
  timestamp: z.iso.datetime(),
  slug: z.string().regex(/^\d{10}-[a-z0-9][a-z0-9-]{0,39}$/),
  prompt: z.string(),
  promptSource: z.enum(['inline', 'file', 'stdin']),
  readOnlyPolicy: z.enum(['enforced', 'bestEffort', 'none']),
  tools: z
    .array(
      z.object({
        toolId: z.string().min(1),
        status: z.enum(['success', 'error', 'timeout', 'skipped']),
        exitCode: z.number(),
        outputFile: z.string(),
      }),
    )
    .min(1),
});

function isRunDirectory(path: string): boolean {
  const name = basename(path);
  if (!/^\d{10}-[a-z0-9][a-zA-Z0-9-]*$/.test(name)) return false;
  try {
    const marker = join(path, RUN_MARKER);
    const stat = lstatSync(marker, { throwIfNoEntry: false });
    if (stat) {
      return (
        stat.isFile() &&
        stat.size === name.length &&
        readFileSync(marker, 'utf8') === name
      );
    }

    const manifest = join(path, 'run.json');
    const file = lstatSync(manifest);
    if (
      !file.isFile() ||
      file.size > 1024 * 1024 ||
      !lstatSync(join(path, 'prompt.md')).isFile()
    ) {
      return false;
    }
    const parsed = legacyRun.safeParse(
      JSON.parse(readFileSync(manifest, 'utf8')),
    );
    if (!parsed.success) return false;
    const slug = parsed.data.slug;
    return (
      name === slug ||
      (name.startsWith(`${slug}-`) &&
        /^\d{13}$/.test(name.slice(slug.length + 1)))
    );
  } catch {
    return false;
  }
}

export function scanCleanupCandidates(
  baseDir: string,
  cutoffMs: number,
): {
  baseExists: boolean;
  candidates: CleanupCandidate[];
  skippedSymlinks: string[];
} {
  if (!existsSync(baseDir)) {
    return { baseExists: false, candidates: [], skippedSymlinks: [] };
  }

  if (!lstatSync(baseDir).isDirectory()) {
    throw new Error('Cleanup requires a directory, not a symlink or file.');
  }

  const skippedSymlinks: string[] = [];
  const candidates: CleanupCandidate[] = [];

  for (const name of readdirSync(baseDir)) {
    const fullPath = join(baseDir, name);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(fullPath);
    } catch {
      continue;
    }

    if (st.isSymbolicLink()) {
      skippedSymlinks.push(name);
      continue;
    }

    if (!st.isDirectory()) continue;

    if (st.mtimeMs < cutoffMs && isRunDirectory(fullPath)) {
      candidates.push({
        name,
        path: fullPath,
        mtimeMs: st.mtimeMs,
        dev: st.dev,
        ino: st.ino,
      });
    }
  }

  candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);
  return { baseExists: true, candidates, skippedSymlinks };
}

export function deleteCleanupCandidates(candidates: CleanupCandidate[]): {
  deleted: string[];
  failed: { path: string; error: string }[];
} {
  const deleted: string[] = [];
  const failed: { path: string; error: string }[] = [];

  for (const c of candidates) {
    try {
      // The directory or its metadata may have changed during confirmation.
      const stat = lstatSync(c.path);
      if (
        !lstatSync(dirname(c.path)).isDirectory() ||
        !stat.isDirectory() ||
        stat.dev !== c.dev ||
        stat.ino !== c.ino ||
        stat.mtimeMs !== c.mtimeMs ||
        !isRunDirectory(c.path)
      ) {
        throw new Error('Run changed after scanning. Preview cleanup again.');
      }
      rmSync(c.path, { recursive: true });
      deleted.push(c.path);
    } catch (e) {
      failed.push({
        path: c.path,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return { deleted, failed };
}
