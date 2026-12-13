import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as discovery from '../../src/core/discovery.js';
import {
  detectInstallation,
  type InstallDetection,
  performUpgrade,
} from '../../src/core/upgrade.js';

function makeDetection(
  partial: Partial<InstallDetection> & { method: InstallDetection['method'] },
): InstallDetection {
  return {
    method: partial.method,
    binaryPath: null,
    resolvedBinaryPath: null,
    installedVersion: null,
    brewVersion: null,
    npmVersion: null,
    npmPrefix: null,
    brewPath: null,
    npmPath: null,
    pnpmPath: null,
    yarnPath: null,
    upgradeCommand: null,
    ...partial,
  };
}

describe('performUpgrade', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  it('directs Homebrew users to the fork release', async () => {
    const runCommand = vi.fn().mockReturnValue({ ok: true, exitCode: 0 });
    const detection = makeDetection({
      method: 'homebrew',
      brewPath: '/usr/local/bin/brew',
    });
    const result = await performUpgrade(detection, {}, { runCommand });
    expect(runCommand).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.message).toContain('github.com/luka2i/counselors');
  });

  it.each([
    ['npm', ['install', '-g']],
    ['pnpm', ['add', '-g']],
    ['yarn', ['global', 'add']],
  ] as const)(
    'pins the checked release and refuses %s downgrades',
    async (method, args) => {
      const root = mkdtempSync(join(tmpdir(), 'manager-test-'));
      try {
        const bin = join(root, method === 'yarn' ? '.yarn' : method, 'bin');
        mkdirSync(bin, { recursive: true });
        const binary = join(bin, 'counselors');
        const manager = join(bin, method);
        let version = '0.9.0-dev.0';
        vi.spyOn(discovery, 'getBinaryVersion').mockImplementation(
          () => version,
        );
        const lock = `${binary}.upgrade-lock`;
        const runCommand = vi.fn(() => ({ ok: existsSync(lock), exitCode: 0 }));
        const fetchFn = vi.fn(async () =>
          Response.json({ tag_name: 'v0.8.0' }),
        );
        const deps = {
          findBinaryFn: (name: string) =>
            name === 'counselors' ? binary : name === method ? manager : null,
          realpathFn: (path: string) => path,
          captureCommand: (_cmd: string, params: string[]) => ({
            ok: true,
            exitCode: 0,
            stderr: '',
            stdout:
              params[0] === 'prefix'
                ? join(root, 'npm')
                : JSON.stringify({
                    dependencies: { '@luka2i/counselors': { version } },
                  }),
          }),
          homeDir: root,
          runCommand,
          fetchFn,
        };
        const detection = detectInstallation(deps);
        expect(detection.method).toBe(method);
        const kept = await performUpgrade(detection, {}, deps);
        expect(kept.message).toContain('Kept 0.9.0-dev.0');
        expect(runCommand).not.toHaveBeenCalled();
        version = '0.7.0';
        const old = detectInstallation(deps);
        fetchFn.mockImplementationOnce(async () => {
          version = '0.9.0-dev.0';
          return Response.json({ tag_name: 'v0.8.0' });
        });
        expect((await performUpgrade(old, {}, deps)).message).toContain(
          'changed during upgrade',
        );
        expect(runCommand).not.toHaveBeenCalled();
        expect(existsSync(lock)).toBe(false);
        version = '0.7.0';
        expect((await performUpgrade(old, {}, deps)).ok).toBe(true);
        expect(existsSync(lock)).toBe(false);
        expect(runCommand).toHaveBeenCalledWith(manager, [
          ...args,
          'https://github.com/luka2i/counselors/releases/download/v0.8.0/counselors.tgz',
        ]);
        mkdirSync(lock);
        expect((await performUpgrade(old, {}, deps)).message).toContain(
          'in progress',
        );
        expect(runCommand).toHaveBeenCalledTimes(1);
        expect(existsSync(lock)).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'excludes account markers from real manager probes and installation',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'manager-env-'));
      try {
        const manager = join(root, 'npm');
        const log = join(root, 'calls');
        vi.stubEnv('OPENAI_API_KEY', 'marker');
        vi.stubEnv('CODEX_HOME', 'marker-dir');
        vi.stubEnv('npm_config_registry', 'https://registry.example.test');
        writeFileSync(
          manager,
          `#!/usr/bin/env node
const env=process.env;
const op=process.argv[2];
require('node:fs').appendFileSync(__dirname+'/calls',JSON.stringify([op,!!env.OPENAI_API_KEY,!!env.CODEX_HOME,env.npm_config_registry])+'\\n');
if(op==='prefix') console.log(__dirname);
if(op==='ls') console.log(JSON.stringify({dependencies:{'@luka2i/counselors':{version:'0.7.0'}}}));
`,
          { mode: 0o700 },
        );
        const deps = {
          findBinaryFn: (name: string) =>
            name === 'counselors'
              ? join(root, 'counselors')
              : name === 'npm'
                ? manager
                : null,
          fetchFn: async () => Response.json({ tag_name: 'v0.8.0' }),
        };
        const detection = detectInstallation(deps);
        expect((await performUpgrade(detection, {}, deps)).ok).toBe(true);
        expect(
          readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line)),
        ).toEqual(
          ['prefix', 'ls', 'prefix', 'ls', 'install'].map((op) => [
            op,
            false,
            false,
            'https://registry.example.test',
          ]),
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('refuses unsafe standalone upgrades without --force', async () => {
    const detection = makeDetection({
      method: 'standalone',
      binaryPath: '/usr/bin/counselors',
    });
    const result = await performUpgrade(detection, { force: false });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('--force');
  });

  it('returns an error for unknown method', async () => {
    const detection = makeDetection({ method: 'unknown' });
    const result = await performUpgrade(detection);
    expect(result.ok).toBe(false);
  });
});
