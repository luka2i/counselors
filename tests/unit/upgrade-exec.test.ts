import { describe, expect, it, vi } from 'vitest';
import {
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
      const runCommand = vi.fn().mockReturnValue({ ok: true, exitCode: 0 });
      const fetchFn = vi.fn(async () => Response.json({ tag_name: 'v0.8.0' }));
      const detection = makeDetection({
        method,
        [`${method}Path`]: `/usr/bin/${method}`,
        installedVersion: '0.9.0-dev.0',
      });
      const kept = await performUpgrade(detection, {}, { runCommand, fetchFn });
      expect(kept.message).toContain('Kept 0.9.0-dev.0');
      expect(runCommand).not.toHaveBeenCalled();
      detection.installedVersion = '0.7.0';
      expect(
        (await performUpgrade(detection, {}, { runCommand, fetchFn })).ok,
      ).toBe(true);
      expect(runCommand).toHaveBeenCalledWith(`/usr/bin/${method}`, [
        ...args,
        'https://github.com/luka2i/counselors/releases/download/v0.8.0/counselors.tgz',
      ]);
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
