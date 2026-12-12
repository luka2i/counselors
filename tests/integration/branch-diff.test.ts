import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve('dist/cli.js');
let cwd: string;
let base: string;
let head: string;
const flags = ['--diff', 'branch', '--base', 'origin/main'];
function git(...args: string[]) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}
function call(args: string[], input = '') {
  return spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd,
    input,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      XDG_CONFIG_HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_EXTERNAL_DIFF: 'never-invoke-this-driver',
    },
    timeout: 10000,
  });
}
function run(args: string[], input = '') {
  const result = call(args, input);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

describe.skipIf(process.platform === 'win32')('branch review', () => {
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'branch-review-'));
    git('init', '-q', '-b', 'main');
    writeFileSync(join(cwd, 'code'), 'baseline\n');
    git('add', 'code');
    git('commit', '-qm', 'base');
    base = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', base);
    git('checkout', '-qb', 'feature');
    writeFileSync(join(cwd, 'code'), 'feature change\n');
    git('commit', '-qam', 'feature');
    head = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/feature', head);
    mkdirSync(join(cwd, 'counselors'));
    writeFileSync(
      join(cwd, 'counselors', 'config.json'),
      JSON.stringify({
        version: 1,
        tools: {
          echo: {
            binary: process.execPath,
            custom: true,
            stdin: true,
            readOnly: { level: 'enforced' },
            extraFlags: [
              '-e',
              `require('node:fs').writeFileSync('called','yes');process.stdin.pipe(process.stdout)`,
            ],
          },
        },
      }),
    );
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));
  it('marks unstaged changes beyond an exact staged byte budget', () => {
    writeFileSync(join(cwd, 'code'), 'staged\n');
    git('add', 'code');
    const size = Buffer.byteLength(git('diff', '--staged')) + 1;
    const configPath = join(cwd, 'counselors', 'config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.defaults = { maxContextKb: 1 };
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(join(cwd, 'context'), 'a'.repeat(1024 - size));
    const review = () =>
      readFileSync(
        run(['mkdir', 'Review', '--context', 'context', '--diff', 'working'])
          .promptFilePath,
        'utf8',
      );
    expect(review()).not.toContain('[truncated]');
    writeFileSync(join(cwd, 'code'), 'unstaged\n');
    expect(review()).toContain('[truncated]');
  });
  it('compares a clean pushed branch, reports resolved commits and preserves the source file', () => {
    const file = join(cwd, 'agents', 'counselors', 'original', 'prompt.md');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'Review this');
    const result = run(['run', '-f', file, ...flags]);
    expect(result.branchDiff).toEqual({
      base: 'origin/main',
      baseCommit: base,
      mergeBase: base,
      head,
      truncated: false,
    });
    expect(readFileSync(file, 'utf8')).toBe('Review this');
    const report = result.tools[0].outputFile;
    expect(dirname(report)).not.toBe(dirname(file));
    expect(readFileSync(report, 'utf8')).toContain('+feature change');
    expect(readFileSync(join(dirname(report), 'summary.md'), 'utf8')).toContain(
      base,
    );
    expect(git('rev-parse', 'HEAD')).toBe(head);
  });
  it('uses the merge base even on detached HEAD and leaves both kinds of pending edits out', () => {
    git('checkout', '-q', 'main');
    writeFileSync(join(cwd, 'code'), 'base only\n');
    git('commit', '-qam', 'advance main');
    git('checkout', '-q', '--detach', head);
    writeFileSync(join(cwd, 'code'), 'pending staged\n');
    git('add', 'code');
    writeFileSync(join(cwd, 'code'), 'pending unstaged\n');
    const result = run(
      ['loop', '--rounds', '1', '--diff', 'branch', '--base', 'main'],
      'Check change',
    );
    expect(result.branchDiff).toMatchObject({
      baseCommit: git('rev-parse', 'main'),
      mergeBase: base,
      head,
    });
    const report = result.tools[0].outputFile;
    const body = readFileSync(report, 'utf8');
    expect(body).toContain('+feature change');
    expect(body).not.toMatch(/pending staged|pending unstaged|base only/);
    expect(
      readFileSync(join(dirname(report), '..', 'final-notes.md'), 'utf8'),
    ).toContain(head);
    const working = run(['mkdir', 'Review', '--diff', 'working']);
    const content = readFileSync(working.promptFilePath, 'utf8');
    expect(content).toContain('+pending staged');
    expect(content).toContain('+pending unstaged');
    expect(content).not.toContain('+feature change');
    expect(
      readFileSync(
        run(['mkdir', 'Review', '--context', '.']).promptFilePath,
        'utf8',
      ),
    ).toBe(content);
  });
  it('rejects unsafe refs, invalid combinations and empty comparisons before invoking any provider', () => {
    for (const opts of [
      ['--base', 'main'],
      ['--diff', 'auto'],
      ['--diff', 'branch'],
      ...['--help', 'main..HEAD', 'HEAD:code', 'missing', 'origin/feature'].map(
        (ref) => ['--diff', 'branch', '--base', ref],
      ),
    ]) {
      const r = call(['loop', 'inspect', ...opts]);
      expect(r.status, r.stdout).toBe(1);
      expect(r.stderr).toMatch(
        /--diff|--base|Cannot resolve|No committed changes/,
      );
    }
    expect(existsSync(join(cwd, 'called'))).toBe(false);
    expect(existsSync(join(cwd, 'agents'))).toBe(false);
  });
  it('marks truncation without splitting Unicode, even for a patch larger than the Git buffer', () => {
    writeFileSync(join(cwd, 'code'), '🦋'.repeat(70000));
    git('commit', '-qam', 'large change');
    writeFileSync(
      join(cwd, '.counselors.json'),
      JSON.stringify({ defaults: { maxContextKb: 1 } }),
    );
    const r = run(['mkdir', ...flags], 'Inspect');
    expect(r.branchDiff.truncated).toBe(true);
    const prompt = readFileSync(r.promptFilePath, 'utf8');
    expect(prompt).toContain('[truncated]');
    expect(prompt).toContain('🦋');
    expect(prompt).not.toContain('\ufffd');
    expect(Buffer.byteLength(prompt)).toBeLessThan(2048);
  });
  it.each([{ extra: [] }, { extra: ['--preset', 'bughunt'] }])(
    'retains the patch after loop prompt generation (%j)',
    ({ extra }) => {
      const result = run([
        'loop',
        'Review',
        '--rounds',
        '1',
        ...flags,
        ...extra,
      ]);
      const text = readFileSync(result.tools[0].outputFile, 'utf8');
      expect(text).toContain('+feature change');
      expect(text).toContain('## General Guidelines');
    },
  );
  it('previews the comparison without creating a run or starting a provider', () => {
    const r = call(['run', 'Review', ...flags, '--dry-run']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(head);
    expect(existsSync(join(cwd, 'called'))).toBe(false);
    expect(existsSync(join(cwd, 'agents'))).toBe(false);
  });
  it('accepts a valid ref while Git tracing is enabled but rejects an ambiguous ref', () => {
    const args = [
      'run',
      'Review',
      '--dry-run',
      '--diff',
      'branch',
      '--base',
      'main',
    ];
    const withTrace = () =>
      spawnSync(process.execPath, [cli, ...args], {
        cwd,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          XDG_CONFIG_HOME: cwd,
          GIT_TRACE: '1',
        },
      });
    const result = withTrace();
    expect(result.status, result.stderr).toBe(0);
    git('tag', 'main', head);
    expect(withTrace().stderr).toMatch(/ambiguous/);
  });
  it('warns and shows the change inventory even when later files do not fit', () => {
    writeFileSync(join(cwd, 'aaa.txt'), 'x'.repeat(32000));
    writeFileSync(join(cwd, 'zzz.ts'), 'export const hidden=true;');
    git('add', 'aaa.txt', 'zzz.ts');
    git('commit', '-qm', 'long first file');
    writeFileSync(
      join(cwd, '.counselors.json'),
      JSON.stringify({ defaults: { maxContextKb: 4 } }),
    );
    const result = call(['mkdir', 'Review', ...flags]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('truncated');
    const prompt = readFileSync(
      JSON.parse(result.stdout).promptFilePath,
      'utf8',
    );
    expect(prompt).toContain('zzz.ts');
    expect(prompt).not.toContain('export const hidden');
  });
});
