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

const cli = resolve('dist/cli.js');
let home: string;
let config: string;
function install(name: string, code: string) {
  const path = join(home, name);
  writeFileSync(
    path,
    `#!${process.execPath}
 const fs=require('node:fs');
 const args=process.argv.slice(2).join(' ');
 if(args==='--version'){console.log('1.0');process.exit(0)}
 ${code}`,
    { mode: 0o700 },
  );
  return path;
}
function check(group: string) {
  return spawnSync(process.execPath, [cli, 'doctor', '--group', group], {
    cwd: home,
    encoding: 'utf8',
    env: {
      HOME: home,
      XDG_CONFIG_HOME: home,
      PATH: home,
      OLLAMA_HOST: '127.0.0.1:9',
    },
    timeout: 12000,
  });
}
const readOnly = { level: 'bestEffort' };
describe.skipIf(process.platform === 'win32')('doctor --group', () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'doctor-group-'));
    mkdirSync(join(home, 'counselors'));
    config = join(home, 'counselors', 'config.json');
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  it('checks only members and probes each model catalog once without advancing the cache', () => {
    const binary = install(
      'opencode',
      `fs.appendFileSync('calls',args+'\\n'); if(args==='models --pure') console.log('vendor/one');`,
    );
    const base = { binary, adapter: 'opencode', readOnly };
    const tools = {
      first: { ...base, extraFlags: ['--model', 'vendor/one'] },
      second: { ...base, extraFlags: ['--model', 'vendor/retired'] },
      excluded: { binary: join(home, 'absent'), adapter: 'amp', readOnly },
    };
    const original = JSON.stringify({
      version: 1,
      tools,
      groups: {
        top: ['first', 'second', 'first'],
        other: ['excluded'],
        bad: ['missing'],
      },
    });
    writeFileSync(config, original);
    const result = check('top');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('vendor/one listed');
    expect(result.stdout).toContain('vendor/retired not listed');
    expect(result.stdout).not.toMatch(/other|excluded|missing|Amp settings/);
    expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('models --pure\n');
    expect(readFileSync(config, 'utf8')).toBe(original);
    expect(existsSync(join(home, 'counselors', 'model-cache'))).toBe(false);
    expect(check('other').status).toBe(1);
    expect(check('bad').stdout).toContain(
      'References missing tool(s): missing',
    );
  });
  it('fails for unknown, empty or broken groups without falling back to every profile', () => {
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        groups: { empty: [], broken: ['unconfigured'] },
      }),
    );
    for (const group of ['unknown', 'constructor', 'empty', 'broken']) {
      expect(check(group).status).toBe(1);
    }
  });
  it('distinguishes defaults, aliases, custom commands, and unavailable catalogs', () => {
    const binary = install(
      'fake',
      `fs.appendFileSync('calls',args+'\\n');process.exit(1)`,
    );
    const tools = {
      one: {
        binary,
        adapter: 'claude',
        extraFlags: ['--model', 'fable'],
        readOnly,
      },
      two: { binary, adapter: 'opencode', readOnly },
      mine: {
        binary,
        adapter: 'custom',
        custom: true,
        extraFlags: ['--model', 'private'],
        readOnly,
      },
      four: {
        binary,
        adapter: 'codex',
        extraFlags: ['-m', 'missing'],
        readOnly,
      },
    };
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        tools,
        groups: { top: Object.keys(tools) },
      }),
    );
    const result = check('top');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('fable (CLI alias');
    expect(result.stdout).toContain('CLI default');
    expect(result.stdout).toContain('codex catalog unavailable');
    expect(result.stdout).not.toContain('private');
    expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('debug models\n');
  });
  it('uses the saved Ollama endpoint for native and Codex lookups and flags cloud aliases', () => {
    const binary = install(
      'ollama',
      `if(args==='list'&&process.env.OLLAMA_HOST==='http://127.0.0.1:11334') console.log('local:latest 1234567890ab 1 GB today\\nremote:latest 123456789abc - today');`,
    );
    const native = {
      binary,
      custom: true,
      adapter: 'custom',
      readOnly,
      stdin: true,
      inlinePriorOutputs: true,
      ollamaHost: 'http://127.0.0.1:11334',
    };
    const tools = {
      first: { ...native, extraFlags: ['run', 'local'] },
      second: {
        adapter: 'codex',
        binary: install('codex', 'process.exit(1)'),
        ollamaHost: native.ollamaHost,
        readOnly,
        extraFlags: ['--oss', '--local-provider', 'ollama', '-m', 'remote'],
      },
    };
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        tools,
        groups: { top: Object.keys(tools) },
      }),
    );
    const result = check('top');
    expect(result.stdout).toContain('local listed in ollama');
    expect(result.stdout).toContain('remote is a cloud model');
    expect(result.status).toBe(1);
  });
});
