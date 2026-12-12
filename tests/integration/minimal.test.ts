import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve('dist/cli.js');
let cwd: string;
let log: string;
const top = ['alpha', 'beta', 'gamma', 'delta'];
const adapters = [
  'claude',
  'codex',
  'grok',
  'antigravity',
  'amp',
  'gemini',
  'opencode',
];

function command(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: cwd },
    timeout: 15000,
  });
}
function run(...args: string[]) {
  const r = command(...args);
  expect(r.status, r.stderr + r.stdout).toBe(0);
  return JSON.parse(r.stdout);
}
function calls() {
  const rows = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as {
          name: string;
          cwd: string;
          args: string[];
          text: string;
          stdin?: string;
          compat?: string;
          settings?: Record<string, unknown>;
          permission?: string;
        },
    );
  expect(new Set(rows.map((r) => r.cwd)).size).toBe(rows.length);
  for (const r of rows) {
    expect(r.cwd).not.toBe(cwd);
    expect(existsSync(r.cwd)).toBe(false);
  }
  return rows;
}

describe('minimal dispatch without inference services', () => {
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'test-minimal-'));
    log = join(cwd, 'calls.jsonl');
    mkdirSync(join(cwd, 'counselors'));
    writeFileSync(join(cwd, 'AGENTS.md'), 'Do not send project instructions.');
    const binary = join(cwd, 'fixture');
    writeFileSync(
      binary,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if(args.includes('--help')){
  console.error('--model -m -p -c --output-format --tools --strict-mcp-config --safe-mode --disable-slash-commands --no-session-persistence --sandbox --skip-git-repo-check --ephemeral --ignore-user-config --enable --disable --deny --no-memory --verbatim --disable-web-search --no-subagents --prompt-file --settings --add-dir --print-timeout -x --settings-file --extensions --policy --allowed-mcp-server-names --pure');
  process.exit(0);
}
if(args.includes('features')){
  for(let i=0;i<args.length;i++)if(['--enable','--disable'].includes(args[i]))console.log(args[i+1],'stable',args[i]==='--enable');
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(`${log}.starts`)}, 'start\\n');
const name = args[args.indexOf('--model')+1];
const text = fs.readFileSync('prompt.md','utf8');
const stdin = ['gamma','delta'].includes(name) ? undefined : fs.readFileSync(0,'utf8');
const config = ['comparison.json','.gemini/settings.json'].find(file => fs.existsSync(file));
const settings = config && JSON.parse(fs.readFileSync(config,'utf8'));
const compat = process.env.GROK_CLAUDE_SKILLS_ENABLED;
const permission = process.env.OPENCODE_PERMISSION;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({name,args,text,stdin,cwd:process.cwd(),compat,settings,permission})+'\\n');
if(text === 'fail'){console.error('original failure');process.exit(1)}
if(text === 'unicode'){console.log('a'+'я'.repeat(500));process.exit(0)}
if(text === 'retry' && fs.readFileSync(${JSON.stringify(log)},'utf8').trim().split('\\n').length===1){
  fs.writeFileSync('session','unused');
  console.error('temporary HTTP 503');
  process.exit(1);
}
if(fs.existsSync('session'))process.exit(1);
if(text.startsWith('Judge each')){
  const votes = text.split('\\n').filter(l=>l.startsWith('{"source":')).slice(1).map(l=>({id:JSON.parse(l).source,scores:[7,7,7,7],why:'Reason'}));
  console.log(JSON.stringify({votes}));
}else console.log('Reply from '+name);
`,
      { mode: 0o755 },
    );
    const tools = Object.fromEntries(
      adapters.map((adapter, i) => {
        const name = top[i] ?? adapter;
        return [
          name,
          {
            adapter,
            binary,
            readOnly: { level: 'enforced' },
            extraFlags: [
              '--model',
              name,
              ...(name === 'beta'
                ? ['-c', 'model_reasoning_effort=xhigh']
                : []),
            ],
          },
        ];
      }),
    );
    writeFileSync(
      join(cwd, 'counselors', 'config.json'),
      JSON.stringify({
        version: 1,
        tools,
        groups: { top },
        defaults: { maxParallel: 2 },
      }),
    );
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it('previews limitations and refuses the entire strict plan before any launches', () => {
    const preview = command(
      'run',
      '-g',
      'top',
      '--minimal',
      '--dry-run',
      'Question',
    );
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain('--safe-mode');
    expect(preview.stdout).toContain('skip_host_skill_discovery');
    expect(preview.stderr).toContain('Partial support for --minimal on gamma');
    expect(preview.stderr).toContain('Partial support for --minimal on delta');
    for (const args of [
      ['run', '-g', 'top'],
      ['run', '-t', 'alpha,gamma', '--read-only', 'strict'],
      ['run', '-t', 'alpha,beta', '--synthesize', 'gamma'],
      ['loop', '-t', 'alpha', '--synthesize', 'delta'],
      ['council', '-t', 'alpha,beta', '--judge', 'gamma', '--max-calls', '3'],
    ]) {
      const r = command(...args, '--minimal-strict', 'Question');
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('--minimal-strict stopped before dispatch');
    }
    for (const args of [
      ['run', '--read-only', 'off'],
      ['loop', '--preset', 'review'],
      ['loop', '--discovery-tool', 'alpha'],
    ])
      expect(
        command(...args, '-t', 'alpha', '--minimal', 'Question').status,
      ).toBe(1);
    expect(existsSync(log)).toBe(false);
  });
  it('blocks missing CLI flags and incompatible Codex features before the first model call', () => {
    const binary = join(cwd, 'fixture');
    const source = readFileSync(binary, 'utf8');
    writeFileSync(binary, source.replace('--safe-mode', '--safe-mode-old'));
    const missing = command(
      'run',
      '-t',
      'beta,alpha',
      '--minimal-strict',
      'Question',
    );
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Missing CLI options: --safe-mode');
    writeFileSync(
      binary,
      source.replace(
        "console.log(args[i+1],'stable'",
        "console.log(args[i+1],'removed'",
      ),
    );
    for (const args of [
      ['run', '-t', 'alpha,gamma', '--synthesize', 'beta', '--minimal'],
      ['loop', '-t', 'alpha,beta', '--minimal-strict'],
      [
        'council',
        '-t',
        'alpha,gamma',
        '--judge',
        'beta',
        '--max-calls',
        '3',
        '--minimal',
      ],
    ]) {
      const r = command(...args, 'Question');
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('Codex does not support feature');
    }
    expect(existsSync(log)).toBe(false);
  });
  it('reports unsupported features in doctor without dispatching', () => {
    const fixture = join(cwd, 'fixture');
    const source = readFileSync(fixture, 'utf8').replace(
      'const name = args[',
      "if(args.includes('--version')){console.log('1.0.0');process.exit(0)}\nconst name = args[",
    );
    writeFileSync(
      fixture,
      source.replace(
        "args[i]==='--enable'",
        "args[i]==='--enable' || args[i+1]==='plugins'",
      ),
    );
    const r = spawnSync(process.execPath, [cli, 'doctor', '--minimal'], {
      cwd,
      env: { ...process.env, XDG_CONFIG_HOME: cwd },
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain(
      'did not apply the required "plugins" setting',
    );
    expect(existsSync(log)).toBe(false);
  });
  it.each(['shell_tool', 'apps', 'skill_mcp_dependency_install'])(
    'stops before a strict launch when Codex ignores disabling %s',
    (name) => {
      const binary = join(cwd, 'fixture');
      const code = readFileSync(binary, 'utf8').replace(
        "args[i]==='--enable'",
        `args[i]==='--enable'||args[i+1]==='${name}'`,
      );
      writeFileSync(binary, code);
      const r = command('run', '-t', 'alpha,beta', '--minimal-strict', 'test');
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(
        `did not apply the required "${name}" setting`,
      );
      expect(existsSync(`${log}.starts`)).toBe(false);
    },
  );
  it('uses the exact executable found outside PATH without changing the profile', () => {
    const dir = join(cwd, '.local', 'bin');
    mkdirSync(dir, { recursive: true });
    const name = 'test-counselors-off-path';
    const binary = join(dir, name);
    renameSync(join(cwd, 'fixture'), binary);
    const code = readFileSync(binary, 'utf8').replace(
      "args[i]==='--enable'",
      "args[i]==='--enable'||args[i+1]==='unified_exec'",
    );
    writeFileSync(binary, code);
    const file = join(cwd, 'counselors', 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    cfg.tools.beta.binary = name;
    writeFileSync(file, JSON.stringify(cfg));
    const r = spawnSync(
      process.execPath,
      [
        cli,
        'loop',
        '-t',
        'beta',
        '--minimal-strict',
        '--rounds',
        '2',
        '--json',
        'test',
      ],
      {
        cwd,
        env: { ...process.env, HOME: cwd, XDG_CONFIG_HOME: cwd },
        encoding: 'utf8',
        timeout: 15000,
      },
    );
    expect(r.status, r.stderr).toBe(0);
    for (const round of JSON.parse(r.stdout).rounds)
      expect(round.tools[0].status).toBe('success');
    expect(calls()).toHaveLength(2);
    expect(JSON.parse(readFileSync(file, 'utf8')).tools.beta.binary).toBe(name);
  });
  it('clips minimal loop history on UTF-8 boundaries', () => {
    const file = join(cwd, 'counselors', 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    cfg.defaults.maxContextKb = 2;
    writeFileSync(file, JSON.stringify(cfg));
    run('loop', '-t', 'alpha', '--minimal', '--rounds', '2', 'unicode');
    const second = calls()[1].text;
    expect(second.endsWith(`a${'я'.repeat(127)}`)).toBe(true);
    expect(second).not.toContain('\uFFFD');
  });
  it('keeps one invocation per author, isolates each CLI and records partial support', () => {
    const result = run('run', '-g', 'top', '--minimal', 'Question');
    expect(result.minimal).toEqual({
      strict: false,
      partial: ['gamma', 'delta'],
    });
    const rows = calls();
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.text === 'Question')).toBe(true);
    const [claude, codex, grok, agy] = top.map(
      (id) => rows.find((r) => r.name === id)!,
    );
    expect(claude.args).toEqual(
      expect.arrayContaining([
        '--safe-mode',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--tools',
        '',
      ]),
    );
    expect(claude.stdin).toBe('Question');
    expect(codex.stdin).toBe('Question');
    expect(codex.args).toEqual(
      expect.arrayContaining([
        '--ephemeral',
        '--ignore-user-config',
        'skip_host_skill_discovery',
        'omit_skill_descriptions',
        'skills.bundled.enabled=false',
        'project_doc_max_bytes=0',
        'model_reasoning_effort=xhigh',
      ]),
    );
    expect(codex.args.join(' ')).toContain('--disable plugins');
    expect(grok.args).toEqual(
      expect.arrayContaining([
        '--verbatim',
        '--no-memory',
        '--no-subagents',
        '--prompt-file',
      ]),
    );
    expect(grok.compat).toBe('0');
    expect(agy.args).toContain('--disable-slash-commands');
    expect(agy.args.join(' ')).not.toContain('read_file(*)');
  });
  it('applies adapter policies only in temporary workspaces', () => {
    const r = run('run', '-t', 'amp,gemini,opencode', '--minimal', 'Question');
    expect(r.minimal.partial).toEqual(['amp', 'gemini', 'opencode']);
    const rows = calls();
    expect(rows.every((r) => r.stdin === 'Question')).toBe(true);
    expect(rows.find((r) => r.name === 'amp')?.settings).toMatchObject({
      'amp.skills.disableClaudeCodeSkills': true,
      'amp.tools.disable': ['*'],
    });
    const gemini = rows.find((r) => r.name === 'gemini');
    expect(gemini?.settings).toMatchObject({ skills: { enabled: false } });
    expect(gemini?.args).toContain('--extensions');
    expect(rows.find((r) => r.name === 'opencode')?.permission).toBe(
      '{"*":"deny"}',
    );
    expect(existsSync(join(cwd, '.gemini'))).toBe(false);
  });
  it('protects explicit context and applies the same controls to the final reviewer', () => {
    writeFileSync(join(cwd, 'notes.txt'), 'Some context');
    const r = run(
      'run',
      '-t',
      'alpha,beta',
      '--minimal-strict',
      '--context',
      'notes.txt',
      '--synthesize',
      'alpha',
      'Question',
    );
    expect(r.minimal).toEqual({ strict: true, partial: [] });
    const rows = calls();
    expect(rows).toHaveLength(3);
    expect(rows[0].text).toContain('Some context');
    expect(rows[0].text).not.toContain('Do not send project instructions.');
    expect(rows[2].args).toContain('--safe-mode');
    expect(rows[2].text).toContain('Reply from beta');
  });
  it('skips discovery and passes bounded inline excerpts to the next round', () => {
    run('loop', '-t', 'alpha', '--minimal', '--rounds', '2', 'Question');
    const rows = calls();
    expect(rows).toHaveLength(2);
    expect(rows[0].stdin).toBe('Question');
    expect(rows[1].stdin).toContain('Reply from alpha');
    expect(rows[1].stdin).not.toContain('round-1/');
  });
  it('preserves the council budget in minimal mode for answers, votes and synthesis', () => {
    const r = run(
      'council',
      '-g',
      'top',
      '--minimal',
      '--max-calls',
      '9',
      '--synthesize',
      'alpha',
      'Question',
    );
    expect(r.launchedCalls).toBe(9);
    expect(r.plan.minimal.partial).toEqual(['gamma', 'delta']);
    const rows = calls();
    expect(rows).toHaveLength(9);
    expect(rows.filter((r) => r.args.includes('--safe-mode'))).toHaveLength(3);
    expect(rows.filter((r) => r.args.includes('--verbatim'))).toHaveLength(2);
    expect(rows[8].text).toContain('Write one final');
    const reuse = run(
      'council',
      '-g',
      'top',
      '--minimal-strict',
      '--from',
      r.outputDir,
      '--judge',
      'beta',
    );
    expect(reuse.plan).toMatchObject({
      totalCalls: 1,
      minimal: { strict: true, partial: [] },
    });
    expect(calls()).toHaveLength(9);
  });
  it('reapplies minimal controls in a fresh directory on explicit retry', () => {
    const result = run(
      'run',
      '-t',
      'alpha',
      '--minimal',
      '--retries',
      '1',
      '--retry-delay',
      '5ms',
      'retry',
    );
    expect(result.tools[0]).toMatchObject({ attempts: 2, status: 'success' });
    const rows = calls();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.args.includes('--safe-mode'))).toBe(true);
  });
  it('removes the workspace after provider failure without falling back', () => {
    const r = command('run', '-t', 'alpha', '--minimal', 'fail');
    expect(JSON.parse(r.stdout).tools[0]).toMatchObject({
      status: 'error',
      error: expect.stringContaining('original failure'),
    });
    expect(readFileSync(`${log}.starts`, 'utf8')).toBe('start\n');
    expect(calls()).toHaveLength(1);
  });
});
