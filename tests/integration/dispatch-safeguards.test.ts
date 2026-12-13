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
      ['x'.repeat(248)],
      ['NUL'],
      ['COM1.log'],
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

  it('keeps group overlap separate from explicit extra requests', () => {
    setup(
      { a: profile(), b: profile(), c: profile() },
      { left: ['a', 'b'], right: ['b', 'c'] },
    );
    const r = call('run', '-g', 'left,right', '-f', 'input.md', '--json');
    expect(r.status, r.stderr).toBe(0);
    expect(
      JSON.parse(r.stdout).tools.map((t: { toolId: string }) => t.toolId),
    ).toEqual(['a', 'b', 'c']);
    expect(read(events).trim().split('\n')).toHaveLength(3);
  });

  it('never searches PATH for missing relative recipients or probes', () => {
    const bin = join(cwd, 'bin');
    mkdirSync(bin);
    env.PATH = `${bin}:${env.PATH}`;
    const source = `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(events)}, 'started\\n');
console.log('OK');
`;
    writeFileSync(join(bin, 'reviewer'), source, { mode: 0o700 });
    setup({
      a: profile(),
      b: profile(),
      c: profile(),
      outside: { ...profile(), binary: './reviewer' },
      writer: { adapter: 'claude', binary: './reviewer', readOnly },
    });
    for (const command of [
      ['council', '-t', 'a,b,c', '--chair', 'outside', '--max-calls', '7'],
      ['run', '-t', 'writer', '--minimal'],
    ]) {
      const r = call(...command, '-f', 'input.md');
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/executable not found/i);
    }
    expect(existsSync(events)).toBe(false);
    writeFileSync(
      join(cwd, 'reviewer'),
      source.replace('started', 'selected'),
      { mode: 0o700 },
    );
    const r = call(
      'council',
      '-t',
      'a,b,c',
      '--judge',
      'outside',
      '--max-calls',
      '4',
      '-f',
      'input.md',
    );
    // The stand-in returns text instead of a ballot. The selected path is still observable.
    expect(r.status).toBe(1);
    expect(read(events)).toContain('selected');
    expect(read(events)).not.toContain('started');
  });

  it.each(['--model=', '-m='])(
    'normalizes OpenCode %s before validation, help checks and account routing',
    (prefix) => {
      const binary = join(cwd, 'opencode');
      env.OPENAI_API_KEY = 'marker';
      env.ANTHROPIC_API_KEY = 'other';
      writeFileSync(
        binary,
        `#!/usr/bin/env node
const args=process.argv.slice(2);
if(args.includes('--help')) console.log('run --pure --model -m');
else {
  require('node:fs').appendFileSync(__dirname+'/events',JSON.stringify([args,!!process.env.OPENAI_API_KEY,!!process.env.ANTHROPIC_API_KEY])+'\\n');
  console.log('OK');
}
`,
        { mode: 0o700 },
      );
      const oc = {
        binary,
        adapter: 'opencode',
        extraFlags: [`${prefix}openai/demo`],
        readOnly: { level: 'bestEffort' },
      };
      setup({ oc, a: profile(), b: profile() });
      expect(call('council', '-t', 'oc,a,b', '--dry-run', 'Q').status).toBe(0);
      expect(call('tools', 'test', 'oc').status).toBe(0);
      for (const mode of [[], ['--minimal']]) {
        const response = call('run', '--json', '-t', 'oc', ...mode, 'Q');
        expect(response.status, response.stderr).toBe(0);
        expect(JSON.parse(response.stdout).tools[0].status).toBe('success');
      }
      const records = read(events)
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(records).toEqual(
        Array(3).fill([
          ['run', '--pure', prefix.slice(0, -1), 'openai/demo'],
          true,
          false,
        ]),
      );
      for (const extraFlags of [
        [`${prefix}--trust`],
        [`${prefix}openai/demo`, '--model', 'anthropic/demo'],
      ]) {
        setup({ oc: { ...oc, extraFlags }, a: profile(), b: profile() });
        expect(
          call('council', '-t', 'oc,a,b', '--max-calls', '6', 'Q').status,
        ).toBe(1);
      }
      expect(read(events).trim().split('\n')).toHaveLength(3);
    },
  );

  it('only gives provider keys to the selected executable and adapter', () => {
    const bin = join(cwd, 'bin');
    mkdirSync(bin);
    env.PATH = `${bin}:${env.PATH}`;
    env.GOOGLE_API_KEY = 'google-marker';
    env.AMP_API_KEY = 'amp-marker';
    env.OPENAI_API_KEY = 'openai-marker';
    const source = `#!/usr/bin/env node
const a=process.argv.slice(2);
const env=process.env;
const keys=['AMP_API_KEY','OPENAI_API_KEY','GOOGLE_API_KEY'].filter(k=>env[k]);
require('node:fs').appendFileSync(${JSON.stringify(events)}, JSON.stringify([require('node:path').basename(__filename),a[0],keys])+'\\n');
console.log('1.0');
`;
    for (const name of ['amp', 'selected-amp', 'wrapper', 'oc']) {
      writeFileSync(join(bin, name), source, { mode: 0o700 });
    }
    setup(
      {
        antigravity: {
          binary: join(bin, 'wrapper'),
          adapter: 'typo',
          readOnly,
          extraFlags: ['--model', 'demo'],
        },
        selected: {
          binary: join(bin, 'selected-amp'),
          adapter: 'amp',
          readOnly,
        },
        oc: {
          binary: join(bin, 'oc'),
          adapter: 'opencode',
          readOnly,
          extraFlags: ['--model=openai/demo'],
        },
      },
      { diagnostics: ['antigravity'] },
    );
    const check = call('doctor', '--group', 'diagnostics');
    expect(check.status, check.stdout + check.stderr).toBe(0);
    expect(JSON.parse(read(events))).toEqual(['wrapper', '--version', []]);
    const response = call(
      'run',
      '-t',
      'selected,oc',
      '--read-only',
      'off',
      '-f',
      'input.md',
      '--json',
    );
    expect(response.status, response.stderr).toBe(0);
    const rows = read(events)
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    expect(rows.filter(([name]) => name === 'amp')).toEqual([]);
    expect(rows.filter(([, stage]) => stage === 'usage')).toEqual([
      ['selected-amp', 'usage', ['AMP_API_KEY']],
      ['selected-amp', 'usage', ['AMP_API_KEY']],
    ]);
    expect(rows).toContainEqual(['oc', 'run', ['OPENAI_API_KEY']]);
  });

  it.each([
    ['ollama', 'ollama', 'OLLAMA_MODELS'],
    ['lmstudio', 'lms', 'LMSTUDIO_HOME'],
  ])(
    'uses the same %s directory for discovery, probes and prompts',
    (provider, cmd, key) => {
      const bin = join(cwd, 'bin');
      mkdirSync(bin);
      env.PATH = `${bin}:${env.PATH}`;
      env[key] = 'alternate';
      env.OPENAI_API_KEY = 'marker';
      writeFileSync(
        join(bin, cmd),
        `#!/usr/bin/env node
const a=process.argv.slice(2);
const stage=a.includes('--help')?'help':a[0];
require('node:fs').appendFileSync(${JSON.stringify(events)}, JSON.stringify([stage,process.env.${key},!!process.env.OPENAI_API_KEY])+'\\n');
if(stage==='ls')console.log(JSON.stringify([{modelKey:'sample'}]));
else if(stage==='list')console.log('NAME ID SIZE MODIFIED\\nsample:latest abc 1 GB today');
else if(stage==='help')console.log('--dont-fetch-catalog -p');
else console.log('1.0');
`,
        { mode: 0o700 },
      );
      const added = call('tools', 'add-local', provider, 'sample');
      expect(added.status, added.stderr).toBe(0);
      const cfg = JSON.parse(read(config));
      cfg.groups = { local: [provider] };
      writeFileSync(config, JSON.stringify(cfg));
      writeFileSync(events, '');
      const check = call('doctor', '--group', 'local', '--minimal');
      expect(check.status, check.stdout + check.stderr).toBe(0);
      const run = call(
        'run',
        '-t',
        provider,
        '--minimal',
        '-f',
        'input.md',
        '--json',
      );
      expect(run.status, run.stderr).toBe(0);
      const rows = read(events)
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s));
      const phases = rows.map(([stage]) => stage);
      expect(phases).toEqual(
        expect.arrayContaining([
          '--version',
          'help',
          cmd === 'lms' ? 'ls' : 'list',
          cmd === 'lms' ? 'chat' : 'run',
        ]),
      );
      for (const [, path, leaked] of rows)
        expect([path, leaked]).toEqual([join(cwd, 'alternate'), false]);
    },
  );

  it('preserves complete 10 MiB reports for reuse and excludes clipped answers', () => {
    setup({
      a: profile("process.stdout.write('Ї'.repeat(5*1024*1024))"),
      b: profile(),
      c: profile(),
      large: profile("process.stdout.write('a'.repeat(10*1024*1024+1))"),
      judge: profile(`console.log(JSON.stringify({
        synthesis:'Combined answer',
        votes:['A','B','C'].map(id=>({id,scores:[6,7,8,9],why:'Evidence'}))
      }))`),
    });
    const r = call('run', '-t', 'a,b,c,large', '-f', 'input.md', '--json');
    expect(r.status, r.stderr).toBe(0);
    const { tools } = JSON.parse(r.stdout);
    expect(tools[0].status).toBe('success');
    expect(tools[0].outputSha256).toBeTruthy();
    expect(tools[3]).toMatchObject({ status: 'error', outputTruncated: true });
    expect(tools[3].outputSha256).toBeUndefined();
    const dir = dirname(tools[0].outputFile);
    const preview = call('council', '-t', 'a,b,c', '--from', dir, '--json');
    expect(preview.status, preview.stderr).toBe(0);
    const invalid = call(
      'council',
      '-t',
      'a,b,large',
      '--from',
      dir,
      '--max-calls',
      '3',
    );
    expect(invalid.status).toBe(1);
    expect(read(events).trim().split('\n')).toHaveLength(4);
    const vote = call(
      'council',
      '-t',
      'a,b,c',
      '--from',
      dir,
      '--judge',
      'judge',
      '--max-calls',
      '1',
      '--json',
    );
    expect(vote.status, vote.stderr).toBe(0);
    expect(JSON.parse(vote.stdout)).toMatchObject({
      status: 'success',
      launchedCalls: 1,
    });
  });

  it.each(['first,repeat', 'repeat,first', 'repeat,again'])(
    'preserves within-group multiplicity for %s',
    (groups) => {
      setup(
        { a: profile(), b: profile(), c: profile() },
        {
          first: ['a', 'b'],
          repeat: ['b', 'b', 'c'],
          again: ['b', 'a', 'b'],
        },
      );
      const args = ['-g', groups, '-f', 'input.md'];
      expect(call('council', ...args, '--max-calls', '8').stderr).toContain(
        'distinct profiles',
      );
      expect(existsSync(events)).toBe(false);
      const result = call('run', ...args, '--json');
      expect(
        JSON.parse(result.stdout)
          .tools.map((t: { toolId: string }) => t.toolId)
          .sort(),
      ).toEqual(['a', 'b', 'b__2', 'c']);
    },
  );

  it('rejects repointed Grok aliases in all active roles before sending any prompt', () => {
    const binary = join(cwd, 'agent');
    writeFileSync(binary, '#!/bin/sh\necho "Different CLI 1.0.0"\n', {
      mode: 0o700,
    });
    setup({
      a: profile(),
      b: profile(),
      c: profile(),
      d: profile(),
      stale: { binary, adapter: 'grok', readOnly: { level: 'bestEffort' } },
    });
    for (const [mode, role] of [
      ['council', '--judge'],
      ['council', '--chair'],
      ['council', '--synthesize'],
      ['run', '--synthesize'],
      ['loop', '--synthesize'],
    ]) {
      const r = call(
        mode,
        '-t',
        'a,b,c,d',
        role,
        'stale',
        ...(mode === 'council' ? ['--max-calls', '9'] : []),
        '-f',
        'input.md',
      );
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('Cannot verify agent');
    }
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

  it.each(['run', 'council'])(
    'does not reuse partial responses from an interrupted %s even on exit 0',
    async (mode) => {
      const slow = profile(`
      process.on('SIGTERM', () => { fs.writeSync(1, 'partial'); process.exit(0); });
      fs.writeFileSync(events+'.ready','ready');
      setTimeout(()=>{},9000);
    `);
      setup({ a: profile(), b: profile(), c: slow });
      const child = spawn(
        process.execPath,
        [
          cli,
          mode,
          '-t',
          'a,b,c',
          '-o',
          'results',
          ...(mode === 'council' ? ['--max-calls', '6'] : []),
          'Question',
        ],
        { cwd, env, stdio: 'ignore' },
      );
      const closed = once(child, 'close');
      try {
        const root = join(cwd, 'results');
        await waitFor(() => existsSync(`${events}.ready`));
        const dir = join(root, readdirSync(root)[0]);
        await waitFor(
          () => existsSync(join(dir, 'a.md')) && existsSync(join(dir, 'b.md')),
        );
        child.kill('SIGINT');
        expect((await closed)[0]).toBe(1);
        const { tools } = JSON.parse(read(join(dir, 'run.json')));
        expect(tools[0].status).toBe('success');
        expect(tools[1].status).toBe('success');
        expect(tools[2]).toMatchObject({
          status: 'error',
          error: 'Interrupted before completion.',
        });
        expect(tools[2].outputSha256).toBeUndefined();
        expect(read(join(dir, 'c.md'))).toBe('partial');
        const reuse = call(
          'council',
          '-t',
          'a,b,c',
          '--from',
          dir,
          '--max-calls',
          '3',
        );
        expect(reuse.status).toBe(1);
        expect(reuse.stderr).toContain('successful saved answer for c');
        expect(read(events).trim().split('\n')).toHaveLength(3);
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        await closed;
      }
    },
  );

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
        if (stage !== 'answers') {
          // Cancelling a later stage must not invalidate completed authors.
          const preview = call(
            'council',
            '-t',
            'a,b,c',
            '--from',
            dirname(manifest),
            '--dry-run',
          );
          expect(preview.status, preview.stderr).toBe(0);
        }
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
