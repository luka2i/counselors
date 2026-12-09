import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve('dist/cli.js');
let dir: string;
let env: NodeJS.ProcessEnv;
function call(...args: string[]) {
  return execFileSync(process.execPath, [cli, ...args], {
    env,
    cwd: dir,
    encoding: 'utf8',
  });
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'local-profiles-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const codex = join(bin, 'codex');
  writeFileSync(codex, '#!/bin/sh\ncat >/dev/null\nprintf "OK\\n"\n');
  chmodSync(codex, 0o700);
  env = {
    ...process.env,
    XDG_CONFIG_HOME: dir,
    PATH: bin + delimiter + process.env.PATH,
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('local model profiles', () => {
  it.each([
    'ollama',
    'lmstudio',
  ])('adds and runs a %s profile without changing existing profiles', (provider) => {
    call('tools', 'add-local', provider, 'user/model:tag');
    const file = join(dir, 'counselors', 'config.json');
    const snapshot = readFileSync(file, 'utf8');
    expect(JSON.parse(snapshot).tools[provider].extraFlags).toContain(
      'user/model:tag',
    );
    expect(call('tools', 'test', provider)).toContain('OK');
    call('run', '-t', provider, '-f', writePrompt());
    const duplicate = spawnSync(
      process.execPath,
      [cli, 'tools', 'add-local', provider, 'another-model'],
      { env, cwd: dir },
    );
    expect(duplicate.status).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(snapshot);
  });
  it('rejects an unsupported provider and an option-shaped model ID', () => {
    for (const args of [
      ['external', 'model'],
      ['ollama', '--', '--version'],
    ]) {
      expect(
        spawnSync(process.execPath, [cli, 'tools', 'add-local', ...args], {
          env,
          cwd: dir,
        }).status,
      ).not.toBe(0);
    }
  });
});

function writePrompt(): string {
  const path = join(dir, 'prompt.md');
  writeFileSync(path, 'Reply OK');
  return path;
}
