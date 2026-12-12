import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
      if(args[0]==='--version') console.log('2026.12.10-bbb5732');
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
  it('lists OpenCode models and omits the old Cursor catalog', () => {
    const result = run('tools', 'models', 'opencode');
    expect(result.status, result.stderr).toBe(0);
    expect(
      JSON.parse(result.stdout).opencode.map((m: { id: string }) => m.id),
    ).toEqual(['default', 'vendor/nested/model']);
    expect(run('tools', 'models', 'cursor').status).toBe(1);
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

describe.skipIf(process.platform === 'win32')(
  'unified Grok Build discovery',
  () => {
    beforeEach(() => {
      cwd = mkdtempSync(join(tmpdir(), 'counselors-grok-'));
      symlinkSync(process.execPath, join(cwd, 'node'));
    });
    afterEach(() => rmSync(cwd, { recursive: true, force: true }));

    function probe(...args: string[]) {
      return spawnSync(process.execPath, [cli, ...args], {
        cwd,
        env: {
          HOME: cwd,
          PATH: cwd,
          XDG_CONFIG_HOME: cwd,
          XAI_API_KEY: 'test-only',
          CURSOR_API_KEY: 'other-test-only',
        },
        encoding: 'utf8',
        timeout: 12000,
      });
    }

    const unified = `
    if(args[0]==='--version') {
      if(process.env.XAI_API_KEY || process.env.CURSOR_API_KEY) process.exit(2);
      console.log('grok 2.0.15 (build 123) [unified]');
    } else if (args[0]==='models') {
      console.log('  * grok-4.7 (default)\\n  - composer-2.5');
    } else {
      fs.writeFileSync('invoked',args.join(' '));
      if(process.env.CURSOR_API_KEY || !args.includes('--prompt-file')) process.exit(3);
      console.log('OK');
    }
  `;
    const unrelated = `
    if(args[0]==='--version') console.log('Other agent 2.0.15 [unified]');
    else fs.writeFileSync('unexpected','called');
  `;

    it('uses a verified agent for discovery, model listing and dispatch, then catches a changed alias', () => {
      const path = install('agent', unified);
      const init = probe('init', '--auto');
      expect(init.status, init.stderr).toBe(0);
      const profiles = JSON.parse(init.stdout).configured;
      expect(profiles).toContainEqual(
        expect.objectContaining({
          adapter: 'grok',
          id: 'grok-default',
          binary: path,
        }),
      );
      expect(
        profiles.some((t: { adapter: string }) => t.adapter === 'cursor'),
      ).toBe(false);
      const models = probe('tools', 'models', 'grok', '--json');
      expect(
        JSON.parse(models.stdout).grok.map((m: { id: string }) => m.id),
      ).toEqual(['default', 'grok-4.7', 'composer-2.5']);
      writeFileSync(join(cwd, 'input.md'), 'test');
      const dispatch = () =>
        probe('run', '-t', 'grok-default', '-f', 'input.md', '--json');
      const result = dispatch();
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(cwd, 'invoked'), 'utf8')).toContain(
        '--sandbox read-only',
      );
      install('agent', unrelated);
      const failed = dispatch();
      expect(failed.stderr + failed.stdout).toContain('Cannot verify agent');
      expect(existsSync(join(cwd, 'unexpected'))).toBe(false);
    });

    it('skips unrelated agent binaries and an unmerged cursor-agent', () => {
      install('agent', unrelated);
      install(
        'cursor-agent',
        unrelated.replace('Other agent 2.0.15 [unified]', '2026.12.10-bbb5732'),
      );
      const models = probe('tools', 'models', 'grok', '--json');
      expect(
        JSON.parse(models.stdout).grok.map((m: { id: string }) => m.id),
      ).toEqual(['default']);
      expect(existsSync(join(cwd, 'unexpected'))).toBe(false);
    });

    it('prefers an existing grok binary and never adds a second provider', () => {
      const path = install('grok', "console.log('grok 1.0.106')");
      install('agent', unified);
      const init = probe('init', '--auto');
      const profiles = JSON.parse(init.stdout).configured.filter(
        (t: { adapter: string }) => ['cursor', 'grok'].includes(t.adapter),
      );
      expect(profiles).toEqual([
        expect.objectContaining({ adapter: 'grok', binary: path }),
      ]);
    });
  },
);
