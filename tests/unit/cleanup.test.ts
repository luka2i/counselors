import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RUN_MARKER } from '../../src/constants.js';
import {
  deleteCleanupCandidates,
  parseDurationMs,
  scanCleanupCandidates,
} from '../../src/core/cleanup.js';
import { resolveOutputDir } from '../../src/core/prompt-builder.js';

describe('parseDurationMs', () => {
  it('parses duration with units', () => {
    expect(parseDurationMs('1d')).toBe(24 * 60 * 60 * 1000);
    expect(parseDurationMs('12h')).toBe(12 * 60 * 60 * 1000);
    expect(parseDurationMs('30m')).toBe(30 * 60 * 1000);
    expect(parseDurationMs('45s')).toBe(45 * 1000);
    expect(parseDurationMs('500ms')).toBe(500);
    expect(parseDurationMs('2w')).toBe(2 * 7 * 24 * 60 * 60 * 1000);
  });

  it('supports decimals and trimming', () => {
    expect(parseDurationMs('1.5h')).toBe(90 * 60 * 1000);
    expect(parseDurationMs('  1D  ')).toBe(24 * 60 * 60 * 1000);
  });

  it('treats a bare number as days', () => {
    expect(parseDurationMs('7')).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('throws on invalid input', () => {
    expect(() => parseDurationMs('')).toThrow();
    expect(() => parseDurationMs('abc')).toThrow();
    expect(() => parseDurationMs('1x')).toThrow();
  });
});

describe('scanCleanupCandidates', () => {
  it('reports base dir missing', () => {
    const base = join(tmpdir(), `counselors-cleanup-missing-${Date.now()}`);
    const result = scanCleanupCandidates(base, Date.now());
    expect(result.baseExists).toBe(false);
    expect(result.candidates).toEqual([]);
  });

  let base: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'counselors-cleanup-'));
  });
  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });
  const slug = '1700000000-old-run';
  const future = () => Date.now() + 60_000;

  it('only selects old marked runs and preserves other directories, including name collisions', () => {
    const unmarked = join(base, slug);
    mkdirSync(unmarked);
    const oldDir = resolveOutputDir(base, slug);
    resolveOutputDir(base, '1700000001-new');
    const old = new Date(Date.now() - parseDurationMs('2d'));
    for (const path of [oldDir, unmarked]) utimesSync(path, old, old);
    expect(existsSync(join(unmarked, RUN_MARKER))).toBe(false);
    const result = scanCleanupCandidates(
      base,
      Date.now() - parseDurationMs('1d'),
    );
    expect(result.candidates.map((c) => c.name)).toEqual([basename(oldDir)]);
    expect(deleteCleanupCandidates(result.candidates).deleted).toEqual([
      oldDir,
    ]);
    expect(existsSync(unmarked)).toBe(true);
  });

  it('requires the matching manifest and prompt for a legacy run', () => {
    const dir = join(base, slug);
    mkdirSync(dir);
    const path = join(dir, 'run.json');
    const manifest = {
      timestamp: new Date().toISOString(),
      slug,
      prompt: 'review',
      promptSource: 'inline',
      readOnlyPolicy: 'enforced',
      tools: [
        { toolId: 'cli', status: 'success', exitCode: 0, outputFile: 'cli.md' },
      ],
    };
    writeFileSync(path, JSON.stringify(manifest));
    expect(scanCleanupCandidates(base, future()).candidates).toHaveLength(0);
    writeFileSync(join(dir, 'prompt.md'), 'question');
    for (const text of [
      '{',
      '{}',
      JSON.stringify({ ...manifest, tools: [] }),
      JSON.stringify({ ...manifest, slug: '1700000000-other' }),
    ]) {
      writeFileSync(path, text);
      expect(scanCleanupCandidates(base, future()).candidates).toHaveLength(0);
    }
    writeFileSync(path, JSON.stringify(manifest));
    expect(
      scanCleanupCandidates(base, future()).candidates.map((c) => c.name),
    ).toEqual([slug]);
  });

  it.skipIf(process.platform === 'win32')(
    'never follows symlink roots, directories or marker files',
    () => {
      const dir = join(base, slug);
      mkdirSync(dir);
      const file = join(base, 'external');
      writeFileSync(file, slug);
      symlinkSync(file, join(dir, RUN_MARKER));
      symlinkSync(file, join(dir, 'run.json'));
      const link = join(base, 'link');
      symlinkSync(dir, link);
      expect(() => scanCleanupCandidates(link, future())).toThrow(/symlink/);
      const result = scanCleanupCandidates(base, future());
      expect(result.skippedSymlinks).toEqual(['link']);
      expect(result.candidates).toHaveLength(0);
      rmSync(join(dir, RUN_MARKER));
      expect(scanCleanupCandidates(base, future()).candidates).toHaveLength(0);
    },
  );

  it.each(['directory', 'marker', 'age'])(
    'refuses deletion after the %s changes',
    (changed) => {
      const dir = resolveOutputDir(base, slug);
      const { candidates } = scanCleanupCandidates(base, future());
      expect(candidates).toHaveLength(1);
      if (changed === 'directory') {
        renameSync(dir, join(base, 'original'));
        resolveOutputDir(base, slug);
      } else if (changed === 'marker') {
        writeFileSync(join(dir, RUN_MARKER), 'invalid');
      } else {
        utimesSync(dir, new Date(0), new Date(0));
      }
      const result = deleteCleanupCandidates(candidates);
      expect(result.failed).toHaveLength(1);
      expect(result.deleted).toHaveLength(0);
      expect(existsSync(dir)).toBe(true);
    },
  );
});
