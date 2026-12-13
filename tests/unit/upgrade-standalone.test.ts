import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  getStandaloneAssetName,
  upgradeStandaloneBinary,
} from '../../src/core/upgrade.js';

const assetName = getStandaloneAssetName();
const describeStandalone = assetName ? describe : describe.skip;

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeRelease(tag: string, name: string) {
  return {
    tag_name: tag,
    assets: [
      {
        name,
        browser_download_url: `https://example.test/${name}`,
      },
      {
        name: `${name}.sha256`,
        browser_download_url: `https://example.test/${name}.sha256`,
      },
    ],
  };
}

function makeFetch(opts: {
  tag: string;
  name: string;
  checksumText: string;
  binaryBytes: Buffer;
}) {
  return vi.fn(async (url: string) => {
    if (url.includes('/releases/latest')) {
      return new Response(JSON.stringify(makeRelease(opts.tag, opts.name)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith(`${opts.name}.sha256`)) {
      return new Response(opts.checksumText, { status: 200 });
    }
    if (url.endsWith(opts.name)) {
      return new Response(opts.binaryBytes, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
}

describeStandalone('upgradeStandaloneBinary', () => {
  it('requires explicit consent to install an older stable standalone binary', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'counselors-upgrade-'));
    const target = join(dir, 'test');
    const binaryBytes = Buffer.from('#!/bin/sh\necho 0.8.0\n');
    const fetchFn = makeFetch({
      tag: 'v0.8.0',
      name: assetName!,
      checksumText: `${sha256Hex(binaryBytes)}  ${assetName}\n`,
      binaryBytes,
    });
    try {
      writeFileSync(target, '#!/bin/sh\necho 0.9.0-dev.0\n', { mode: 0o755 });
      const result = await upgradeStandaloneBinary(
        target,
        '0.9.0-dev.0',
        { fetchFn },
        { allowDowngrade: true },
      );
      expect(result.didUpgrade).toBe(true);
      expect(readFileSync(target)).toEqual(binaryBytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['replacement', 'running', 'prerelease', 'stale version'])(
    'leaves the installed executable intact on %s',
    async (scenario) => {
      const dir = mkdtempSync(join(tmpdir(), 'counselors-upgrade-'));
      const target = join(dir, 'test');
      const script = (version: string) =>
        Buffer.from(`#!/bin/sh\necho ${version}\n`);
      const binaryBytes = script('0.8.0');
      const name = assetName!;
      const fetchAsset = makeFetch({
        tag: scenario === 'prerelease' ? 'v0.9.0-rc.1' : 'v0.8.0',
        name,
        checksumText: `${sha256Hex(binaryBytes)}  ${name}\n`,
        binaryBytes,
      });
      const lock = `${target}.upgrade-lock`;
      try {
        writeFileSync(
          target,
          script(scenario === 'stale version' ? '0.9.0' : '0.7.0'),
          { mode: 0o755 },
        );
        if (scenario === 'running') mkdirSync(lock);
        const fetchFn = async (url: string) => {
          if (scenario === 'replacement' && url.endsWith(name))
            writeFileSync(target, script('0.9.0'));
          return fetchAsset(url);
        };
        await expect(
          upgradeStandaloneBinary(target, '0.7.0', { fetchFn }),
        ).rejects.toThrow(
          scenario === 'running'
            ? /in progress/
            : scenario === 'prerelease'
              ? /stable semantic/
              : /changed during upgrade/,
        );
        expect(existsSync(lock)).toBe(scenario === 'running');
        expect(readFileSync(target)).toEqual(
          script(
            ['replacement', 'stale version'].includes(scenario)
              ? '0.9.0'
              : '0.7.0',
          ),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('downloads, verifies checksum, atomically replaces the binary and removes its lock', async () => {
    const name = assetName!;
    const dir = mkdtempSync(join(tmpdir(), 'counselors-upgrade-'));
    const targetPath = join(dir, 'counselors');

    const oldScript = '#!/bin/sh\necho "0.0.1"\n';
    writeFileSync(targetPath, oldScript, { mode: 0o755 });
    chmodSync(targetPath, 0o755);

    const newScript =
      '#!/bin/sh\nif [ "$1" = "--version" ]; then\n  echo "9.9.9"\n  exit 0\nfi\necho "ok"\n';
    const newBytes = Buffer.from(newScript, 'utf-8');
    const checksumText = `${sha256Hex(newBytes)}  ${name}\n`;

    const fetchFn = makeFetch({
      tag: 'v9.9.9',
      name,
      checksumText,
      binaryBytes: newBytes,
    });

    try {
      const result = await upgradeStandaloneBinary(targetPath, '0.0.1', {
        fetchFn,
      });
      expect(result.didUpgrade).toBe(true);
      expect(result.version).toBe('9.9.9');
      expect(result.assetName).toBe(name);

      const updated = readFileSync(targetPath, 'utf-8');
      expect(updated).toContain('9.9.9');
      expect(existsSync(`${targetPath}.bak`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['9.9.9', 'v9.9.9'],
    ['0.9.0-dev.0', 'v0.8.0'],
    ['v0.10.0', 'v0.9.0'],
  ])(
    'keeps %s when the latest release is %s without downloading assets',
    async (installed, tag) => {
      const name = assetName!;
      const dir = mkdtempSync(join(tmpdir(), 'counselors-upgrade-'));
      const targetPath = join(dir, 'counselors');

      const oldScript = '#!/bin/sh\necho "9.9.9"\n';
      writeFileSync(targetPath, oldScript, { mode: 0o755 });
      chmodSync(targetPath, 0o755);

      const fetchFn = vi.fn(async (url: string) => {
        if (url.includes('/releases/latest')) {
          return new Response(JSON.stringify(makeRelease(tag, name)), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });

      try {
        const result = await upgradeStandaloneBinary(targetPath, installed, {
          fetchFn,
        });
        expect(result.didUpgrade).toBe(false);
        expect(result.version).toBe(installed.replace(/^v/, ''));
        expect(fetchFn).toHaveBeenCalledTimes(1);
        expect(readFileSync(targetPath, 'utf-8')).toBe(oldScript);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('fails on checksum mismatch without modifying the existing binary', async () => {
    const name = assetName!;
    const dir = mkdtempSync(join(tmpdir(), 'counselors-upgrade-'));
    const targetPath = join(dir, 'counselors');

    const oldScript = '#!/bin/sh\necho "0.0.1"\n';
    writeFileSync(targetPath, oldScript, { mode: 0o755 });
    chmodSync(targetPath, 0o755);

    const newBytes = Buffer.from('#!/bin/sh\necho "bad"\n', 'utf-8');
    const checksumText = `${'0'.repeat(64)}  ${name}\n`;

    const fetchFn = makeFetch({
      tag: 'v9.9.9',
      name,
      checksumText,
      binaryBytes: newBytes,
    });

    try {
      await expect(
        upgradeStandaloneBinary(targetPath, '0.0.1', { fetchFn }),
      ).rejects.toThrow(/Checksum mismatch/);
      expect(readFileSync(targetPath, 'utf-8')).toBe(oldScript);
      expect(existsSync(`${targetPath}.bak`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['exit 1', 'echo "9.9.8"'])(
    'leaves the live path untouched while staged validation fails with %s',
    async (response) => {
      const name = assetName!;
      const dir = mkdtempSync(join(tmpdir(), 'counselors-upgrade-'));
      const targetPath = join(dir, 'counselors');

      const oldScript =
        '#!/bin/sh\nif [ "$1" = "--version" ]; then\n  echo "0.0.1"\n  exit 0\nfi\necho "ok"\n';
      writeFileSync(targetPath, oldScript, { mode: 0o755 });
      chmodSync(targetPath, 0o755);

      const before = statSync(targetPath, { bigint: true });
      const badScript = `#!/bin/sh
dir=$(dirname "$0")
case "$dir" in
  */counselors.upgrade-lock) cat "$dir/../counselors" > "$dir/../live-script" ;;
esac
${response}
`;
      const badBytes = Buffer.from(badScript, 'utf-8');
      const checksumText = `${sha256Hex(badBytes)}  ${name}\n`;

      const fetchFn = makeFetch({
        tag: 'v9.9.9',
        name,
        checksumText,
        binaryBytes: badBytes,
      });

      try {
        await expect(
          upgradeStandaloneBinary(targetPath, '0.0.1', { fetchFn }),
        ).rejects.toThrow(/Staged executable validation failed/);

        expect(readFileSync(join(dir, 'live-script'), 'utf8')).toBe(oldScript);
        const after = statSync(targetPath, { bigint: true });
        expect(after.ino).toBe(before.ino);
        expect(after.ctimeNs).toBe(before.ctimeNs);
        expect(existsSync(`${targetPath}.upgrade-lock`)).toBe(false);
        expect(readFileSync(targetPath, 'utf-8')).toBe(oldScript);
        expect(existsSync(`${targetPath}.bak`)).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
