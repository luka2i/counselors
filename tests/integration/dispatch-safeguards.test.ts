import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve('dist/cli.js');
let cwd: string;
let env: NodeJS.ProcessEnv;
let config: string;
let events: string;
const read = (file: string) => readFileSync(file, 'utf8');
const readOnly = { level: 'enforced' };

function profile(code = "console.log('answer')") {
  return {
    binary: process.execPath,
    custom: true,
    readOnly,
    stdin: true,
    extraFlags: [
      '-e',
      `
    const fs=require('node:fs');
    const prompt=fs.readFileSync(0,'utf8');
    const events=${JSON.stringify(events)};
    fs.appendFileSync(events,process.cwd()+'\\n');
    ${code}
  `,
    ],
  };
}
function setup(tools: Record<string, unknown>, groups = {}) {
  writeFileSync(
    config,
    JSON.stringify({ version: 1, tools, groups, defaults: { timeout: 10 } }),
  );
}
function call(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 12000,
  });
}
async function waitFor(ready: () => boolean) {
  const deadline = Date.now() + 7000;
  while (!ready() && Date.now() < deadline) await delay(25);
  expect(ready()).toBe(true);
}

describe.skipIf(process.platform === 'win32')('dispatch safeguards', () => {
  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'dispatch-test-')));
    env = {
      HOME: cwd,
      PATH: process.env.PATH,
      TMPDIR: cwd,
      XDG_CONFIG_HOME: cwd,
      NO_COLOR: '1',
    };
    mkdirSync(join(cwd, 'counselors'));
    config = join(cwd, 'counselors', 'config.json');
    events = join(cwd, 'events');
    writeFileSync(join(cwd, 'input.md'), 'Question');
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it.each(['run', 'loop', 'council'])(
    'rejects empty selectors in %s before dispatch',
    (cmd) => {
      setup(
        { a: profile(), b: profile(), c: profile() },
        { all: ['a', 'b', 'c'] },
      );
      const flags =
        cmd === 'loop'
          ? ['--rounds', '1']
          : cmd === 'council'
            ? ['--max-calls', '6']
            : [];
      for (const args of [
        ['-t', ''],
        ['-g', '  '],
        ['-g', 'all', '-t', ' , , '],
      ]) {
        expect(call(cmd, ...flags, ...args, '-f', 'input.md').status).toBe(1);
      }
      expect(existsSync(events)).toBe(false);
    },
  );

  it('protects the source and generated report names before starting any CLI', () => {
    const folder = join(cwd, 'agents', 'counselors', 'draft');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, 'prompt.md');
    writeFileSync(file, 'Keep this input');
    for (const names of [
      ['prompt'],
      ['SUMMARY'],
      ['round-notes'],
      ['test', 'TEST'],
      ['a', 'a', 'A__2'],
    ]) {
      setup(Object.fromEntries(names.map((id) => [id, profile()])));
      expect(call('run', '-t', names.join(','), '-f', file).status).toBe(1);
    }
    expect(read(file)).toBe('Keep this input');
    expect(readdirSync(folder)).toEqual(['prompt.md']);
    expect(existsSync(events)).toBe(false);
  });

  it('preserves explicit repeats after the first overlap with a group', () => {
    setup(
      { a: profile(), b: profile(), c: profile() },
      { all: ['a', 'b', 'c'] },
    );
    const args = ['-g', 'all', '-t', 'b,b', '-f', 'input.md'];
    expect(call('run', ...args, '--dry-run').stdout).toContain('b__2');
    expect(call('council', ...args, '--max-calls', '8').status).toBe(1);
    expect(existsSync(events)).toBe(false);
    const r = call('run', ...args, '--json');
    expect(
      JSON.parse(r.stdout).tools.map((t: { toolId: string }) => t.toolId),
    ).toEqual(['a', 'b', 'c', 'b__2']);
    expect(read(events).trim().split('\n')).toHaveLength(4);
  });

  it('does not grant built-in capabilities to a custom profile called claude', () => {
    setup({ claude: { ...profile(), readOnly: { level: 'none' } } });
    for (const flags of [['--read-only', 'strict'], ['--minimal-strict']]) {
      expect(
        call('run', '-t', 'claude', '-f', 'input.md', ...flags).status,
      ).toBe(1);
    }
    expect(existsSync(events)).toBe(false);
  });

  it.each([1, 2])('stops preparation after blank output on call %i', (n) => {
    const tool = profile(
      `const count=fs.readFileSync(events,'utf8').trim().split('\\n').length; console.log(count===${n}?'  ':'project details')`,
    );
    setup({ a: tool, b: tool });
    const r = call('loop', '--rounds', '1', '-t', 'a,b', 'Assess changes');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/empty output/);
    expect(read(events).trim().split('\n')).toHaveLength(n);
  });

  it('marks a failed round incomplete without requesting more rounds or a comparison', () => {
    const tool = profile(
      `if(fs.readFileSync(events,'utf8').trim().includes('\\n')){console.error('503');process.exit(1)}console.log('first round answer')`,
    );
    setup({ a: tool, reviewer: profile() });
    const r = call(
      'loop',
      '--synthesize',
      'reviewer',
      '-t',
      'a',
      '--rounds',
      '3',
      '-f',
      'input.md',
      '--json',
    );
    expect(JSON.parse(r.stdout)).toMatchObject({
      outcome: 'incomplete',
      totalRounds: 2,
      synthesis: { status: 'skipped' },
    });
    expect(r.stderr).not.toMatch(/converg/i);
    expect(read(events).trim().split('\n')).toHaveLength(2);
  });

  it('keeps simultaneous reports for one prepared prompt in different directories', async () => {
    const folder = join(cwd, 'agents', 'counselors', 'draft');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, 'prompt.md');
    writeFileSync(file, 'Same input');
    setup({
      a: profile(
        `const end=Date.now()+5000;const timer=setInterval(()=>{if(fs.readFileSync(events,'utf8').trim().includes('\\n')||Date.now()>end){clearInterval(timer);console.log(process.pid)}},25)`,
      ),
    });
    const start = async () => {
      const child = spawn(
        process.execPath,
        [cli, 'run', '-t', 'a', '-f', file, '--json'],
        { cwd, env, timeout: 10000 },
      );
      let data = '';
      child.stdout.on('data', (chunk) => {
        data += chunk;
      });
      const [status] = await once(child, 'close');
      expect(status).toBe(0);
      return JSON.parse(data).tools[0].outputFile as string;
    };
    const files = await Promise.all([start(), start()]);
    expect(new Set(files).size).toBe(2);
    expect(files).toContain(join(folder, 'a.md'));
    expect(read(files[0])).not.toBe(read(files[1]));
    for (const path of files)
      expect(
        JSON.parse(read(join(dirname(path), 'run.json'))).tools[0].outputFile,
      ).toBe(path);
  });

  it.each([
    ['SIGINT', 'answers', 3],
    ['SIGTERM', 'answers', 3],
    ['SIGINT', 'ballots', 6],
    ['SIGTERM', 'ballots', 6],
    ['SIGINT', 'synthesis', 7],
    ['SIGTERM', 'synthesis', 7],
  ] as const)(
    'journals starts and clears workspaces on %s during %s',
    async (signal, stage, count) => {
      const tool = profile(`
        const step=prompt.startsWith('Judge each')?'ballots':prompt.startsWith('Write one final')?'synthesis':'answers';
        if(step===${JSON.stringify(stage)}){
          if(${signal === 'SIGINT'})process.on('SIGTERM',()=>{});
          fs.writeFileSync(events+process.pid,process.cwd());
          setTimeout(()=>{},9000);
        }else if(step==='ballots'){
          const votes=['A','B'].map(id=>({id,scores:[6,7,8,9],why:'Докази'}));
          const b=Buffer.from(JSON.stringify({votes}));
          const i=b.indexOf('Д')+1;
          process.stdout.write(b.subarray(0,i));
          setTimeout(()=>process.stdout.write(b.subarray(i)),50);
        }else console.log('first response');
      `);
      setup({ a: tool, b: tool, c: tool });
      const child = spawn(
        process.execPath,
        [
          cli,
          'council',
          '-t',
          'a,b,c',
          '--synthesize',
          'a',
          '--max-calls',
          '7',
          '-o',
          'results',
          'Question',
        ],
        { cwd, env, stdio: 'ignore' },
      );
      const closed = once(child, 'close');
      try {
        const markers = () =>
          readdirSync(cwd).filter((n) => /^events\d+$/.test(n));
        await waitFor(
          () => markers().length === (stage === 'synthesis' ? 1 : 3),
        );
        const root = join(cwd, 'results');
        const manifest = join(root, readdirSync(root)[0], 'council.json');
        expect(JSON.parse(read(manifest)).launchedCalls).toBe(count);
        if (stage === 'synthesis') expect(read(manifest)).toContain('Докази');
        child.kill(signal);
        expect((await closed)[0]).toBe(1);
        expect(JSON.parse(read(manifest))).toMatchObject({
          status: stage === 'synthesis' ? 'ranked' : 'incomplete',
          launchedCalls: count,
        });
        for (const name of markers())
          expect(existsSync(read(join(cwd, name)))).toBe(false);
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        await closed;
      }
    },
  );

  it('scopes API keys and resolves account paths consistently for discovery, minimal probes and dispatch', () => {
    const binary = join(cwd, 'fixture');
    const seen = join(cwd, 'seen');
    writeFileSync(
      binary,
      `#!/usr/bin/env node
const fs=require('node:fs');
const argv=process.argv.slice(2);
const e=process.env;
const stage=argv.includes('--version')?'version':argv.includes('--help')?'help':argv.includes('models')?'models':'run';
fs.appendFileSync(${JSON.stringify(seen)},JSON.stringify({stage,codex:e.CODEX_HOME,claude:e.CLAUDE_CONFIG_DIR,openai:e.OPENAI_API_KEY,anthropic:e.ANTHROPIC_API_KEY})+'\\n');
if(stage==='models')console.log(JSON.stringify({models:[{slug:'demo',display_name:'demo'}]}));
else if(stage==='help')console.log('-p --output-format --tools --strict-mcp-config --safe-mode --disable-slash-commands --no-session-persistence');
else console.log('1.0');
`,
      { mode: 0o700 },
    );
    env.CODEX_HOME = 'codex-user';
    env.CLAUDE_CONFIG_DIR = 'claude-user';
    env.OPENAI_API_KEY = 'openai-marker';
    env.ANTHROPIC_API_KEY = 'claude-marker';
    setup(
      {
        coder: {
          binary,
          adapter: 'codex',
          extraFlags: ['-m', 'demo'],
          readOnly,
        },
        writer: { binary, adapter: 'claude', readOnly },
        custom: {
          binary,
          custom: true,
          stdin: true,
          readOnly,
          passEnv: ['OPENAI_API_KEY'],
        },
        isolated: { binary, custom: true, stdin: true, readOnly },
      },
      { team: ['coder', 'writer'] },
    );
    const dispatch = (...args: string[]) => {
      const r = call(...args);
      expect(r.status, r.stderr).toBe(0);
    };
    dispatch('doctor', '--group', 'team');
    dispatch('run', '-t', 'coder', '-f', 'input.md');
    dispatch('run', '-t', 'writer', '--minimal', '-f', 'input.md');
    dispatch('run', '-t', 'custom,isolated', '-f', 'input.md');
    const codex = join(cwd, 'codex-user');
    const claude = join(cwd, 'claude-user');
    const rows = read(seen)
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row));
    expect(rows).toHaveLength(8);
    expect(rows).toEqual(
      expect.arrayContaining([
        { stage: 'version', codex },
        { stage: 'version', claude },
        { stage: 'help', claude },
        { stage: 'models', codex, openai: 'openai-marker' },
        { stage: 'run', codex, openai: 'openai-marker' },
        { stage: 'run', claude, anthropic: 'claude-marker' },
        { stage: 'run', openai: 'openai-marker' },
        { stage: 'run' },
      ]),
    );
  });
});
