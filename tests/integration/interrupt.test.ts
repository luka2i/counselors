import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';

const cli = resolve(import.meta.dirname, '../../dist/cli.js');

it
  .skipIf(process.platform === 'win32')
  .each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
  'stops the current loop and never launches queued tools after %s',
  async (signal) => {
    const cwd = mkdtempSync(join(tmpdir(), 'counselors-interrupt-'));
    const profile = (script: string) => ({
      binary: process.execPath,
      custom: true,
      stdin: true,
      readOnly: { level: 'enforced' },
      extraFlags: ['-e', script],
    });
    mkdirSync(join(cwd, 'counselors'));
    writeFileSync(join(cwd, 'prompt.md'), 'review');
    writeFileSync(
      join(cwd, 'counselors', 'config.json'),
      JSON.stringify({
        version: 1,
        defaults: { maxParallel: 1, timeout: 10 },
        tools: {
          active: profile(
            "require('node:fs').writeFileSync('ready',''); setTimeout(()=>{}, 10000)",
          ),
          queued: profile("require('node:fs').writeFileSync('unexpected','')"),
        },
      }),
    );
    const child = spawn(
      process.execPath,
      [
        cli,
        'loop',
        '-f',
        'prompt.md',
        '-t',
        'active,queued',
        '--rounds',
        '2',
        '--json',
      ],
      {
        cwd,
        stdio: 'ignore',
        env: { ...process.env, XDG_CONFIG_HOME: cwd },
      },
    );
    const closed = once(child, 'close');
    try {
      const ready = join(cwd, 'ready');
      const deadline = Date.now() + 5000;
      while (
        !existsSync(ready) &&
        child.exitCode === null &&
        Date.now() < deadline
      )
        await delay(25);
      expect(existsSync(ready)).toBe(true);
      expect(child.kill(signal)).toBe(true);
      const [code] = await closed;
      expect(code).toBe(1);
      expect(existsSync(join(cwd, 'unexpected'))).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGTERM');
      await closed;
      rmSync(cwd, { recursive: true, force: true });
    }
  },
  12_000,
);
