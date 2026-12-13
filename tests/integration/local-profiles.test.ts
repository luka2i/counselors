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
  for (const name of ['codex', 'ollama', 'lms']) {
    const binary = join(bin, name);
    writeFileSync(
      binary,
      '#!/bin/sh\ninput=$(cat)\necho "$input" >> seen-stdin\nif [ "$input" = "Reply with exactly: OK" ]; then echo OK; else echo "OK native-response-marker"; fi\n',
    );
    chmodSync(binary, 0o700);
  }
  env = {
    ...process.env,
    HOME: dir,
    XDG_CONFIG_HOME: dir,
    PATH: bin + delimiter + process.env.PATH,
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('local model profiles', () => {
  it.each(['ollama', 'lmstudio'])(
    'adds and runs a %s profile without changing existing profiles',
    (provider) => {
      call('tools', 'add-local', provider, 'user/model:tag');
      const file = join(dir, 'counselors', 'config.json');
      const snapshot = readFileSync(file, 'utf8');
      expect(JSON.parse(snapshot).tools[provider].extraFlags).toContain(
        'user/model:tag',
      );
      expect(call('tools', 'test', provider)).toContain('OK');
      call('run', '-t', provider, '-f', writePrompt());
      call('loop', '-t', provider, '--rounds', '2', '-f', writePrompt());
      expect(readFileSync(join(dir, 'seen-stdin'), 'utf8')).toContain(
        'OK native-response-marker',
      );
      const duplicate = spawnSync(
        process.execPath,
        [cli, 'tools', 'add-local', provider, 'another-model'],
        { env, cwd: dir },
      );
      expect(duplicate.status).toBe(1);
      expect(readFileSync(file, 'utf8')).toBe(snapshot);
    },
  );
  it('can use Codex for repository-aware local agents', () => {
    call('tools', 'add-local', 'ollama', 'user/model:tag', '--driver', 'codex');
    const cfg = JSON.parse(
      readFileSync(join(dir, 'counselors', 'config.json'), 'utf8'),
    );
    expect(cfg.tools.ollama.adapter).toBe('codex');
    expect(cfg.tools.ollama.extraFlags).toContain('--oss');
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
  it('hides cloud models and remote aliases, including an entirely remote list', () => {
    const cmd = join(dir, 'bin', 'ollama');
    writeFileSync(
      cmd,
      '#!/bin/sh\nprintf "NAME ID SIZE MODIFIED\\nalpha:cloud af12345678ab - today\\nremote-alias:latest 112233445566 - today\\n"\n',
    );
    const result = JSON.parse(
      call('tools', 'models', 'ollama', '--details', '--json'),
    );
    expect(result.ollama).toMatchObject({ status: 'updated', models: [] });
    for (const id of ['alpha:cloud', 'org/beta:70b-cloud', 'remote-alias']) {
      const add = spawnSync(
        process.execPath,
        [cli, 'tools', 'add-local', 'ollama', id],
        { env, cwd: dir, encoding: 'utf8' },
      );
      expect(add.status).toBe(1);
      expect(add.stderr).toMatch(/cloud/);
    }
  });
  it('pins custom loopback endpoints to the selected native and Codex profiles', () => {
    env.OLLAMA_HOST = '127.0.0.1:12345';
    writeFileSync(
      join(dir, 'bin', 'ollama'),
      '#!/bin/sh\nif [ "$1" = list ]; then echo "model:latest 1234567890ab 1 GB today"; else echo "$OLLAMA_HOST"; fi\n',
    );
    writeFileSync(
      join(dir, 'bin', 'codex'),
      '#!/bin/sh\necho "$CODEX_OSS_BASE_URL"\n',
    );
    expect(
      JSON.parse(call('tools', 'models', 'ollama', '--json')).ollama[0].id,
    ).toBe('model:latest');
    call('tools', 'add-local', 'ollama', 'model:latest');
    call(
      'tools',
      'add-local',
      'ollama',
      'model:latest',
      '--name',
      'repo',
      '--driver',
      'codex',
    );
    env.OLLAMA_HOST = '127.0.0.1:11434';
    expect(
      JSON.parse(call('tools', 'models', 'ollama', '--offline', '--json'))
        .ollama,
    ).toEqual([]);
    const run = JSON.parse(
      call('run', '-t', 'ollama,repo', '-f', writePrompt(), '--json'),
    );
    expect(
      run.tools.map((t: { outputFile: string }) =>
        readFileSync(t.outputFile, 'utf8').trim(),
      ),
    ).toEqual(['http://127.0.0.1:12345', 'http://127.0.0.1:12345/v1']);
    for (const host of [
      'https://example.org',
      'http://user:pass@localhost:80',
      '127.0.0.1:99999',
    ]) {
      const result = spawnSync(
        process.execPath,
        [cli, 'tools', 'add-local', 'ollama', 'test', '--name', 'remote'],
        { env: { ...env, OLLAMA_HOST: host }, cwd: dir, encoding: 'utf8' },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('loopback');
      expect(result.stderr).not.toContain(host);
    }
  });
});

function writePrompt(): string {
  const path = join(dir, 'prompt.md');
  writeFileSync(path, 'Reply OK');
  return path;
}
