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
import { delimiter, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve(import.meta.dirname, '../../dist/cli.js');
let cwd: string;
function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd,
    env: {
      ...process.env,
      PATH: cwd + delimiter + process.env.PATH,
      XDG_CONFIG_HOME: cwd,
      CURSOR_API_KEY: 'test-only',
    },
    encoding: 'utf8',
    timeout: 8000,
  });
}
function install(name: string, code: string) {
  const path = join(cwd, name);
  writeFileSync(
    path,
    `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
${code}
`,
    { mode: 0o700 },
  );
  return path;
}

describe.skipIf(process.platform === 'win32')('review provider CLIs', () => {
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'counselors-agents-'));
    mkdirSync(join(cwd, 'counselors'));
    const open = install(
      'opencode',
      `
      if(args.join(' ')==='models --pure') console.log('vendor/nested/model');
      else {
        fs.writeFileSync('open.log', args.join(' '));
        if(process.env.CURSOR_API_KEY || JSON.parse(process.env.OPENCODE_PERMISSION).edit!=='deny') process.exit(1);
        console.log(fs.readFileSync(0,'utf8'));
      }`,
    );
    const cursor = install(
      'cursor-agent',
      `
      if(args.join(' ')==='--list-models') console.log('auto - Auto');
      else {
        fs.writeFileSync('cursor.log', args.join(' '));
        if(process.env.CURSOR_API_KEY!=='test-only'||args.includes('--trust')) process.exit(1);
        const file=args.at(-1).match(/^Read the file at (.*) and follow/)[1];
        console.log(fs.readFileSync(file,'utf8'));
      }`,
    );
    const profile = (adapter: string, binary: string, model: string) => ({
      adapter,
      binary,
      extraFlags: ['--model', model],
      readOnly: { level: 'bestEffort' },
    });
    writeFileSync(
      join(cwd, 'counselors/config.json'),
      JSON.stringify({
        version: 1,
        tools: {
          first: profile('opencode', open, 'vendor/nested/model'),
          second: profile('cursor', cursor, 'auto'),
        },
      }),
    );
    writeFileSync(join(cwd, 'input.md'), 'Review fixture');
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));
  it('lists selectable models without running a prompt', () => {
    for (const [id, model] of [
      ['cursor', 'auto'],
      ['opencode', 'vendor/nested/model'],
    ]) {
      const result = run('tools', 'models', id);
      expect(result.status, result.stderr).toBe(0);
      expect(
        JSON.parse(result.stdout)[id].map((m: { id: string }) => m.id),
      ).toEqual(['default', model]);
    }
    expect(existsSync(join(cwd, 'cursor.log'))).toBe(false);
    expect(existsSync(join(cwd, 'open.log'))).toBe(false);
  });
  it('dispatches both profiles with read restrictions', () => {
    const result = run(
      'run',
      '-f',
      'input.md',
      '-t',
      'first,second',
      '--read-only',
      'best-effort',
    );
    expect(result.status, result.stderr).toBe(0);
    const reports = JSON.parse(result.stdout).tools;
    expect(reports).toHaveLength(2);
    for (const report of reports) {
      expect(report.status, report.error).toBe('success');
      expect(readFileSync(report.outputFile, 'utf8')).toContain(
        'Review fixture',
      );
    }
    expect(readFileSync(join(cwd, 'open.log'), 'utf8')).toBe(
      'run --pure --model vendor/nested/model',
    );
    expect(readFileSync(join(cwd, 'cursor.log'), 'utf8')).toContain(
      '--mode ask --sandbox enabled',
    );
  });
  it('rejects both profiles before spawning either under strict policy', () => {
    const result = run(
      'run',
      '-f',
      'input.md',
      '-t',
      'first,second',
      '--read-only',
      'strict',
    );
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('No eligible tools');
    expect(existsSync(join(cwd, 'cursor.log'))).toBe(false);
    expect(existsSync(join(cwd, 'open.log'))).toBe(false);
  });
});
