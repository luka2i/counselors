import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve(import.meta.dirname, '../../dist/cli.js');
let cwd: string;

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env: { ...process.env, XDG_CONFIG_HOME: cwd },
    encoding: 'utf8',
    timeout: 15_000,
  });
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'counselors-policy-'));
  mkdirSync(join(cwd, 'counselors'));
  const profile = (name: string, level: string) => ({
    binary: process.execPath,
    custom: true,
    stdin: true,
    readOnly: { level },
    extraFlags: [
      '-e',
      `require('node:fs').appendFileSync('${name}', 'called\\n'); process.stdin.resume(); console.log('Review this code.');`,
    ],
  });
  writeFileSync(
    join(cwd, 'counselors', 'config.json'),
    JSON.stringify({
      version: 1,
      defaults: { outputDir: 'out' },
      tools: {
        weak: profile('weak', 'bestEffort'),
        strong: profile('strong', 'enforced'),
      },
    }),
  );
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe('strict profiles', () => {
  it('keeps strict project policy when a preset requests weaker defaults', () => {
    writeFileSync(
      join(cwd, '.counselors.json'),
      JSON.stringify({ defaults: { readOnly: 'enforced' } }),
    );
    writeFileSync(
      join(cwd, 'custom.yml'),
      'name: custom\ndescription: review\ndefaultReadOnly: none\n',
    );
    const args = [
      'loop',
      'review',
      '--preset',
      './custom.yml',
      '-t',
      'weak',
      '--dry-run',
    ];
    const result = run(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('No eligible tools');
    expect(run(...args, '--read-only', 'best-effort').status).toBe(0);
  });

  it.each([
    ['--read-only', 'strict'],
    ['--preset', 'bughunt'],
  ])(
    'uses the first eligible tool for both prep phases with %s %s',
    (flag, value) => {
      const result = run(
        'loop',
        'review',
        '-t',
        'weak,strong',
        flag,
        value,
        '--rounds',
        '1',
        '--json',
      );
      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(join(cwd, 'weak'))).toBe(false);
      expect(
        readFileSync(join(cwd, 'strong'), 'utf8').trim().split('\n'),
      ).toHaveLength(3);
    },
  );

  it('rejects a weaker explicit discovery tool before starting work', () => {
    const result = run(
      'loop',
      'review',
      '--preset',
      'bughunt',
      '-t',
      'strong',
      '--discovery-tool',
      'weak',
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('weak');
    for (const name of ['weak', 'strong', 'out'])
      expect(existsSync(join(cwd, name))).toBe(false);
  });

  it.each(['run', 'loop'])(
    'filters %s previews and rejects an empty selection',
    (cmd) => {
      const args = [cmd, 'review', '--read-only', 'strict', '--dry-run', '-t'];
      const preview = run(...args, 'weak,strong');
      expect(preview.status, preview.stderr).toBe(0);
      expect(preview.stdout).toContain('strong');
      expect(preview.stdout).not.toContain('weak');
      const rejected = run(...args, 'weak');
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain('No eligible tools');
      for (const name of ['weak', 'strong', 'out'])
        expect(existsSync(join(cwd, name))).toBe(false);
    },
  );
});
