import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve('dist/cli.js');
let home: string;
let config: string;
let cache: string;
function options() {
  return {
    cwd: home,
    encoding: 'utf8' as const,
    timeout: 15000,
    env: {
      HOME: home,
      PATH: home,
      XDG_CONFIG_HOME: home,
      CODEX_HOME: home,
      CLAUDE_CONFIG_DIR: home,
      XAI_API_KEY: 'unrelated-test-value',
    },
  };
}
function models(...args: string[]) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [cli, 'tools', 'models', '--json', ...args],
      options(),
    ),
  );
}
function install(binary: string, body: string) {
  writeFileSync(
    join(home, binary),
    `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2).join(' ');
${body}`,
    { mode: 0o700 },
  );
}

describe.skipIf(process.platform === 'win32')('catalog refresh', () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'catalog-'));
    symlinkSync(process.execPath, join(home, 'node'));
    config = join(home, 'counselors', 'config.json');
    cache = join(home, 'counselors', 'model-cache');
    mkdirSync(join(home, 'counselors'));
    writeFileSync(config, '{"tools":{},"groups":{"top":[]}}\n');
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  it('compares successful snapshots by ID and never infers removals after failure', () => {
    const list = join(home, 'items');
    install(
      'opencode',
      `if(args==='models --pure')console.log(fs.readFileSync('items','utf8'))`,
    );
    writeFileSync(list, 'org/old\norg/kept');
    const first = models('opencode', '--changes').opencode;
    expect(first.changes).toEqual({
      status: 'baseline',
      previousCheckedAt: null,
      added: [],
      removed: [],
      saved: true,
    });
    expect(first.models).toBeUndefined();
    writeFileSync(list, 'org/kept\norg/new\norg/new');
    const changed = models('opencode', '--changes', '--details').opencode;
    expect(changed.changes).toEqual({
      status: 'compared',
      previousCheckedAt: first.checkedAt,
      added: ['org/new'],
      removed: ['org/old'],
      saved: true,
    });
    expect(changed.models.map((m: { id: string }) => m.id)).toEqual([
      'default',
      'org/kept',
      'org/new',
    ]);
    const cached = models('opencode', '--offline', '--details').opencode;
    expect(cached.changes).toBeUndefined();
    expect(cached.models).toEqual(changed.models);
    writeFileSync(list, 'unreadable');
    expect(models('opencode', '--changes').opencode).toMatchObject({
      status: 'stale',
      changes: { status: 'unavailable', saved: false, added: [], removed: [] },
    });
    writeFileSync(list, 'org/new\norg/kept');
    expect(models('opencode', '--changes').opencode.changes).toMatchObject({
      status: 'compared',
      added: [],
      removed: [],
      previousCheckedAt: changed.checkedAt,
    });
    writeFileSync(list, 'org/again');
    const text = execFileSync(
      process.execPath,
      [cli, 'tools', 'models', 'opencode', '--changes'],
      options(),
    );
    expect(text).toContain('+ org/again');
    expect(text).toContain('- org/kept');
    expect(text).toContain('- org/new');
    expect(text).not.toContain('default');
  }, 15000);
  it('separates empty, unavailable and different catalog sources', () => {
    install('lms', `console.log(fs.readFileSync('items','utf8'))`);
    const list = join(home, 'items');
    writeFileSync(list, '["org/one"]');
    models('lmstudio');
    writeFileSync(list, '[]');
    expect(models('lmstudio', '--changes').lmstudio.changes).toMatchObject({
      status: 'compared',
      removed: ['org/one'],
    });
    install('codex', `console.log('["model1"]')`);
    models('codex');
    install('codex', 'process.exit(1)');
    writeFileSync(join(home, 'models_cache.json'), '["model2"]');
    expect(models('codex', '--changes').codex.changes).toMatchObject({
      status: 'source-changed',
      added: [],
      removed: [],
    });
    expect(models('amp', '--changes').amp.changes).toMatchObject({
      status: 'unavailable',
      removed: [],
    });
    const invalid = spawnSync(
      process.execPath,
      [cli, 'tools', 'models', '--offline', '--changes'],
      options(),
    );
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('--offline');
  }, 15000);
  it('uses a six-hour cache, refreshes on demand and keeps the last good result on errors', () => {
    const original = readFileSync(config, 'utf8');
    const file = join(cache, 'opencode.json');
    const log = join(home, 'calls');
    install(
      'opencode',
      `
      if(args!=='models --pure'||process.env.XAI_API_KEY) process.exit(1);
      fs.appendFileSync('calls','x');
      console.log(fs.readFileSync('output','utf8'));
    `,
    );
    writeFileSync(join(home, 'output'), 'org/first');
    expect(models('opencode', '--offline', '--details').opencode.status).toBe(
      'fallback',
    );
    expect(existsSync(log)).toBe(false);
    expect(models('opencode', '--details').opencode.status).toBe('updated');
    expect(statSync(file).mode & 0o077).toBe(0);
    writeFileSync(join(home, 'output'), 'org/next');
    expect(
      models('opencode').opencode.map((m: { id: string }) => m.id),
    ).toEqual(['default', 'org/first']);
    expect(readFileSync(log, 'utf8')).toBe('x');
    const newest = models('opencode', '--refresh', '--details').opencode;
    expect(newest.models.map((m: { id: string }) => m.id)).toEqual([
      'default',
      'org/next',
    ]);
    writeFileSync(join(home, 'output'), 'invalid private error text');
    expect(models('opencode', '--refresh', '--details').opencode).toEqual({
      ...newest,
      status: 'stale',
    });
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.checkedAt = Date.now() - 6 * 3600 * 1000 - 1;
    data.entries[0].extraFlags = ['--unsafe'];
    writeFileSync(file, JSON.stringify(data));
    const offline = models('opencode', '--offline', '--details').opencode;
    expect(offline.status).toBe('stale');
    expect(offline.models.at(-1).extraFlags).toEqual(['--model', 'org/next']);
    expect(readFileSync(log, 'utf8')).toBe('xxx');
    writeFileSync(join(home, 'output'), 'org/last');
    expect(models('opencode').opencode.at(-1).id).toBe('org/last');
    expect(readFileSync(log, 'utf8')).toBe('xxxx');
    expect(readFileSync(config, 'utf8')).toBe(original);
  }, 15000);
  it('supports all nine providers without running custom executables or importing packages', () => {
    install('amp', `if(args==='models --json') console.log('["vendor/next"]')`);
    install(
      'codex',
      `if(args==='debug models') console.log('{"models":[{"slug":"new-codex"}]}')`,
    );
    install('grok', `if(args==='models') console.log('- grok-new')`);
    install('agy', `if(args==='models') console.log('agy-next\\tNext')`);
    install(
      'opencode',
      `if(args==='models --pure') console.log('vendor/opencode')`,
    );
    install(
      'lms',
      `if(args==='ls --llm --json') console.log('[{"modelKey":"org/local"}]')`,
    );
    install('ollama', `if(args==='list') console.log('NAME ID SIZE MODIFIED')`);
    const dir = join(home, 'cache', 'model-catalog');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'catalog.json'),
      JSON.stringify({
        account: 'private',
        catalog: {
          config: {
            models: [
              {
                id: 'claude-new',
                slug: 'ignored',
                visibility: 'public',
                instructions: 'private',
              },
            ],
          },
        },
      }),
    );
    utimesSync(join(dir, 'catalog.json'), 10, 10);
    writeFileSync(join(dir, 'broken.json'), '{');
    writeFileSync(join(dir, 'metadata.json'), '{}');
    writeFileSync(join(dir, 'account.badges.json'), '["badge"]');
    writeFileSync(join(dir, 'published-floor.json'), '["floor"]');
    const bundle = join(home, 'package', 'bundle');
    mkdirSync(bundle, { recursive: true });
    writeFileSync(
      join(home, 'package', 'package.json'),
      '{"name":"@google/gemini-cli"}',
    );
    writeFileSync(
      join(bundle, 'gemini.js'),
      "require('fs').writeFileSync('executed','bad')",
      { mode: 0o700 },
    );
    writeFileSync(
      join(bundle, 'chunk-1.js'),
      'var DEFAULT_GEMINI_MODEL = "gemini-next";\nvar GEMINI_IMAGE_MODEL = "gemini-image";',
    );
    symlinkSync(join(bundle, 'gemini.js'), join(home, 'gemini'));
    const result = models('--refresh', '--details');
    expect(Object.keys(result)).toHaveLength(9);
    for (const details of Object.values(result))
      expect(details).toMatchObject({ status: 'updated' });
    expect(result.gemini.models).toContainEqual({
      id: 'gemini-next',
      name: 'gemini-next',
      extraFlags: ['-m', 'gemini-next'],
    });
    const ids = result.gemini.models.map((m: { id: string }) => m.id);
    expect(ids).toContain('gemini-3.8-flash');
    expect(ids).not.toContain('gemini-image');
    expect(existsSync(join(home, 'executed'))).toBe(false);
    expect(result.claude.models.map((m: { id: string }) => m.id)).toEqual([
      'default',
      'opus',
      'fable',
      'sonnet',
      'haiku',
      'claude-new',
    ]);
    expect(readFileSync(join(cache, 'claude.json'), 'utf8')).not.toContain(
      'private',
    );
    expect(result.amp.models.map((m: { id: string }) => m.id)).toEqual([
      'default',
      'smart',
      'deep',
      'vendor/next',
    ]);
    expect(result.ollama.models).toEqual([]);
    expect(result.lmstudio.models[0].id).toBe('org/local');
    expect(models('--offline', '--details').codex.status).toBe('cached');
  });
  it('checks local installs every time and distinguishes failure from an empty list', () => {
    install('lms', `console.log(fs.readFileSync('items','utf8'))`);
    writeFileSync(join(home, 'items'), '[{"modelKey":"first"}]');
    expect(models('lmstudio').lmstudio[0].id).toBe('first');
    writeFileSync(join(home, 'items'), '[{"unrelated":"data"}]');
    expect(models('lmstudio', '--details').lmstudio).toMatchObject({
      status: 'stale',
      models: [{ id: 'first' }],
    });
    writeFileSync(join(home, 'items'), 'bad data');
    expect(models('lmstudio', '--details').lmstudio.status).toBe('stale');
    writeFileSync(
      join(home, 'items'),
      '[{"type":"embedding","modelKey":"embed"}]',
    );
    expect(models('lmstudio', '--details').lmstudio).toMatchObject({
      status: 'updated',
      models: [],
    });
    writeFileSync(join(home, 'items'), '[]');
    expect(models('lmstudio', '--details').lmstudio).toMatchObject({
      status: 'updated',
      models: [],
    });
    install('ollama', 'process.exit(1)');
    const dir = join(
      home,
      '.ollama',
      'models',
      'manifests',
      'registry.ollama.ai',
      'library',
      'local',
    );
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'latest'),
      JSON.stringify({
        layers: [
          { mediaType: 'application/vnd.ollama.image.model', size: 1024 },
        ],
      }),
    );
    const external = join(dir, '..', '..', '..', 'hf.co', 'org', 'chat');
    mkdirSync(external, { recursive: true });
    writeFileSync(join(external, 'Q4'), readFileSync(join(dir, 'latest')));
    writeFileSync(join(dir, 'broken'), '{}');
    writeFileSync(
      join(dir, 'cloud'),
      JSON.stringify({ config: {}, layers: [] }),
    );
    expect(models('ollama', '--details').ollama).toMatchObject({
      source: 'Ollama manifests',
      models: expect.arrayContaining([
        expect.objectContaining({ id: 'local:latest' }),
        expect.objectContaining({ id: 'hf.co/org/chat:Q4' }),
      ]),
    });
  });
  it('can dispatch versioned OpenCode IDs alongside long model IDs', () => {
    const versioned = 'vendor/model@v2';
    const long = `vendor/${'a'.repeat(249)}`;
    install('opencode', `console.log('${versioned}\\n${long}')`);
    const catalog = models('opencode', '--details').opencode;
    expect(catalog.status).toBe('updated');
    expect(catalog.models.map((m: { id: string }) => m.id)).toEqual([
      'default',
      versioned,
      long,
    ]);
    expect(models('opencode', '--offline').opencode).toEqual(catalog.models);
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        tools: {
          one: {
            adapter: 'opencode',
            binary: join(home, 'opencode'),
            extraFlags: catalog.models[1].extraFlags,
            readOnly: { level: 'bestEffort' },
          },
        },
      }),
    );
    const result = spawnSync(
      process.execPath,
      [cli, 'run', 'inspect', '-t', 'one', '--dry-run'],
      options(),
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(versioned);
  });
  it('does not probe catalogs when running a saved profile or looping', () => {
    install(
      'opencode',
      `
      if (args.startsWith('models')) fs.writeFileSync('probed','yes');
      console.log('Review complete');
    `,
    );
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        tools: {
          review: {
            adapter: 'opencode',
            binary: join(home, 'opencode'),
            extraFlags: ['--model', 'vendor/one'],
            readOnly: { level: 'bestEffort' },
          },
        },
      }),
    );
    writeFileSync(join(home, 'review.md'), 'Check');
    for (const cmd of [['run'], ['loop', '--rounds', '2']]) {
      const result = spawnSync(
        process.execPath,
        [cli, ...cmd, '-t', 'review', '-f', 'review.md', '--json'],
        options(),
      );
      expect(result.status, result.stderr).toBe(0);
    }
    expect(existsSync(join(home, 'probed'))).toBe(false);
    expect(existsSync(cache)).toBe(false);
  });
  it('rejects symlinked cache files and oversized command output', () => {
    mkdirSync(cache);
    const target = join(home, 'external.json');
    writeFileSync(
      target,
      JSON.stringify({
        version: 1,
        provider: 'amp',
        source: 'CLI',
        checkedAt: Date.now(),
        entries: [{ id: 'vendor/invalid', name: 'Unsafe' }],
      }),
    );
    symlinkSync(target, join(cache, 'amp.json'));
    install('amp', "process.stdout.write('x'.repeat(4200000))");
    expect(models('amp', '--details').amp.status).toBe('fallback');
    expect(readFileSync(target, 'utf8')).toContain('vendor/invalid');
  });
  it('rejects unsafe cache IDs, incompatible options and custom provider names', () => {
    mkdirSync(cache);
    writeFileSync(
      join(cache, 'codex.json'),
      JSON.stringify({
        provider: 'codex',
        version: 1,
        source: 'CLI',
        checkedAt: Date.now(),
        entries: [{ id: '--flag', name: 'Unsafe' }],
      }),
    );
    expect(models('codex', '--offline', '--details').codex.status).toBe(
      'fallback',
    );
    for (const args of [['--offline', '--refresh'], ['../other']]) {
      expect(
        spawnSync(
          process.execPath,
          [cli, 'tools', 'models', ...args],
          options(),
        ).status,
      ).toBe(1);
    }
    writeFileSync(
      join(home, 'models_cache.json'),
      '{"models":[{"slug":"fallback-model"}]}',
    );
    install('codex', 'process.exit(1)');
    expect(models('codex', '--details').codex).toMatchObject({
      source: 'Codex cache',
      models: [{ id: 'fallback-model' }],
    });
  });
});
