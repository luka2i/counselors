import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const cli = resolve(import.meta.dirname, '../../dist/cli.js');
let cwd: string;
const options = () => ({ cwd, env: { ...process.env, XDG_CONFIG_HOME: cwd } });
const read = (name: string) => readFileSync(join(cwd, name), 'utf8');
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'counselors-timing-'));
  mkdirSync(join(cwd, 'counselors'));
  const profile = (id: string) => ({
    binary: process.execPath,
    custom: true,
    stdin: true,
    readOnly: { level: 'enforced' },
    extraFlags: [
      '-e',
      `
      const fs=require('node:fs');
      process.stdin.resume();
      fs.appendFileSync('${id}', 'x');
      if('${id}'==='busy' && fs.statSync('busy').size===1){
        console.error('HTTP 429 Too Many Requests');
        process.exitCode=1;
      } else { console.log('Confirmed'); }
    `,
    ],
  });
  writeFileSync(
    join(cwd, 'counselors/config.json'),
    JSON.stringify({
      version: 1,
      tools: { busy: profile('busy'), ready: profile('ready') },
    }),
  );
  writeFileSync(join(cwd, 'in.md'), 'review');
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

it('retries just the failed tool and preserves machine-readable output', () => {
  const result = spawnSync(
    process.execPath,
    [
      cli,
      'run',
      '-f',
      'in.md',
      '-t',
      'busy,ready',
      '--retries',
      '2',
      '--retry-delay',
      '20ms',
      '--json',
    ],
    { ...options(), encoding: 'utf8', timeout: 8000 },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(read('busy')).toBe('xx');
  expect(read('ready')).toBe('x');
  expect(JSON.parse(result.stdout).tools).toMatchObject([
    { status: 'success', attempts: 2 },
    { status: 'success', attempts: 1 },
  ]);
  expect(result.stderr).toContain('Retry 1/2');
});

it.skipIf(process.platform === 'win32').each(['round', 'retry'])(
  'interrupts the %s wait without another launch',
  async (mode) => {
    const args =
      mode === 'round'
        ? ['-t', 'ready', '--round-delay', '30s']
        : ['-t', 'busy', '--retries', '2', '--retry-delay', '30s'];
    const proc = spawn(
      process.execPath,
      [cli, 'loop', '-f', 'in.md', '--rounds', '2', ...args, '--json'],
      { ...options(), timeout: 8000 },
    );
    const closed = once(proc, 'close');
    let messages = '';
    let sent = false;
    proc.stderr.on('data', (data) => {
      messages += data;
      if (
        !sent &&
        messages.includes(mode === 'round' ? 'before round 2' : 'Retry 1/2')
      ) {
        sent = true;
        proc.kill('SIGINT');
      }
    });
    const [code] = await closed;
    expect(sent, messages).toBe(true);
    expect(code).toBe(1);
    expect(read(mode === 'round' ? 'ready' : 'busy')).toBe('x');
  },
  12_000,
);
