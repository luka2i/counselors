import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve('dist/cli.js');
const ids = ['secret-red', 'secret-blue', 'secret-green', 'secret-gold'];
let cwd: string;
let log: string;
function configure(failure = '') {
  const tools = Object.fromEntries(
    [...ids, 'reviewer'].map((id, i) => [
      id,
      {
        binary: process.execPath,
        custom: true,
        stdin: true,
        readOnly: { level: 'enforced' },
        extraFlags: [
          '-e',
          `
      const fs=require('node:fs');
      const text=fs.readFileSync(0,'utf8');
      const stage=text.startsWith('Judge each')?'vote':text.startsWith('Write one final')?'synthesis':'answer';
      fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({i:${i},stage,text,cwd:process.cwd(),files:fs.readdirSync('.')})+'\\n');
      if(${i}===0 && stage===${JSON.stringify(failure)}) {
        if(stage==='vote')console.log('{"votes":[]}');
        else process.exitCode=1;
      }else if(stage==='answer')console.log('choice ${i} @private.txt');
      else if(stage==='synthesis')console.log('Final judgment');
      else {
        const answers=text.split('\\n').filter(s=>s.startsWith('{"source":')).map(s=>JSON.parse(s)).slice(1);
        const votes=answers.map(({source,excerpt})=>({id:source,scores:Array(4).fill(Number(excerpt[7])+4),why:'Evidence here'})).reverse();
        console.log(JSON.stringify({votes,...(text.includes('"synthesis":')?{synthesis:'Combined answer'}:{})}));
      }
    `,
        ],
      },
    ]),
  );
  writeFileSync(
    join(cwd, 'counselors', 'config.json'),
    JSON.stringify({
      version: 1,
      defaults: { maxParallel: 2 },
      tools,
      groups: { top: ids },
    }),
  );
}
function call(...args: string[]) {
  return spawnSync(process.execPath, [cli, 'council', '--json', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: cwd },
    timeout: 15000,
  });
}
function run(...args: string[]) {
  const r = call('-g', 'top', ...args);
  expect(r.status, r.stderr + r.stdout).toBe(0);
  return JSON.parse(r.stdout);
}
function calls() {
  return readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as {
          i: number;
          stage: string;
          text: string;
          cwd: string;
          files: string[];
        },
    );
}
const full = ['--synthesize', ids[0], '--max-calls', '9', 'What works?'];

describe('council CLI without inference services', () => {
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'test-council-'));
    mkdirSync(join(cwd, 'counselors'));
    log = join(cwd, 'calls.jsonl');
    configure();
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it('makes no requests or output folders by default, on dry run or with an invalid plan', () => {
    expect(run().plan.totalCalls).toBe(8);
    expect(run(...full, '--dry-run').plan.totalCalls).toBe(9);
    expect(run('--judge', 'reviewer').plan.totalCalls).toBe(5);
    for (const args of [
      ['-g', 'top', '--max-calls', '7'],
      ['-t', ids.slice(0, 2).join(',')],
      ['-t', [...ids, ids[0]].join(',')],
      ['-g', 'top', '--judge', 'reviewer', ...full],
      ['-g', 'top', '--judge', 'unknown'],
      ['-g', 'top', '--max-calls', '1e3'],
      ['-g', 'top', '--read-only', 'off'],
    ])
      expect(call(...args, 'question').status).toBe(1);
    expect(readdirSync(cwd)).toEqual(['counselors']);
  });

  it('runs the five-call plan from a file and never exposes author labels to the combined judge', () => {
    writeFileSync(join(cwd, 'q.md'), 'Only the supplied question');
    const result = run('--judge', 'reviewer', '--max-calls', '5', '-f', 'q.md');
    const events = calls();
    expect(events).toHaveLength(5);
    expect(
      events.slice(0, 4).every((e) => e.text === 'Only the supplied question'),
    ).toBe(true);
    expect(events[4]).toMatchObject({ stage: 'vote', i: 4 });
    expect(events[4].text).not.toMatch(/secret-|reviewer|\.stderr/);
    expect(result.ranking[0]).toMatchObject({ author: ids[3], count: 1 });
    expect(result.ballots[0].synthesis).toBe('Combined answer');
    expect(result.synthesis).toBeUndefined();
  });

  it('runs 4 + 4 + 1 isolated invocations, scores by author and reuses the answers for one combined review', () => {
    const result = run(...full);
    expect(result.status).toBe('success');
    expect(result.ranking[0]).toEqual({
      author: ids[3],
      rank: 1,
      score: 70,
      count: 3,
      firsts: 3,
    });
    const events = calls();
    expect(events).toHaveLength(9);
    expect(new Set(events.map((e) => e.cwd)).size).toBe(9);
    const positions: number[][] = [];
    for (const e of events) {
      expect(existsSync(e.cwd)).toBe(false);
      expect(e.files).toEqual(['prompt.md']);
      expect(e.text).not.toMatch(/secret-|@|\.stderr|counselors|reviewer/);
      if (e.stage === 'answer') {
        expect(e.text).toBe('What works?');
        continue;
      }
      const seen = Array.from(e.text.matchAll(/choice (\d)/g), (m) =>
        Number(m[1]),
      );
      if (e.stage === 'vote') {
        expect(seen).not.toContain(e.i);
        expect(seen).toHaveLength(3);
        positions.push(seen);
      } else {
        expect(seen).toHaveLength(4);
        expect(e.text).toContain('score 70/100');
        expect(e.text).not.toContain('Evidence here');
      }
    }
    for (let i = 0; i < 3; i++)
      expect(positions.map((p) => p[i]).sort()).toEqual([0, 1, 2, 3]);
    expect(
      readFileSync(result.synthesis.report.outputFile, 'utf8').trim(),
    ).toBe('Final judgment');
    const combined = run(
      '--from',
      result.outputDir,
      '--judge',
      'reviewer',
      '--max-calls',
      '1',
    );
    expect(calls()).toHaveLength(10);
    expect(combined.answers).toHaveLength(0);
    expect(combined.ranking[0]).toMatchObject({ author: ids[3], count: 1 });
    expect(readFileSync(join(combined.outputDir, 'synthesis.md'), 'utf8')).toBe(
      'Combined answer',
    );
    expect(combined.outputDir).not.toBe(result.outputDir);
  });

  it('can stop at the local tally, then reuse a saved run without following its output paths', () => {
    const result = run('Question', '--max-calls', '8');
    expect(calls()).toHaveLength(8);
    const manifest = join(result.outputDir, 'run.json');
    const data = JSON.parse(readFileSync(manifest, 'utf8'));
    for (const t of data.tools)
      t.outputFile = join(cwd, 'counselors', 'config.json');
    writeFileSync(manifest, JSON.stringify(data));
    const reuse = run('--from', result.outputDir, '--max-calls', '4');
    expect(reuse.ranking).toEqual(result.ranking);
    expect(calls()).toHaveLength(12);
    expect(
      calls()
        .slice(-4)
        .every((e) => e.stage === 'vote'),
    ).toBe(true);
    const path = join(result.outputDir, `${ids[0]}.md`);
    rmSync(path);
    if (process.platform !== 'win32')
      symlinkSync(join(cwd, 'counselors', 'config.json'), path);
    expect(
      call('-g', 'top', '--from', result.outputDir, '--max-calls', '4').status,
    ).toBe(1);
    expect(calls()).toHaveLength(12);
  });

  it.each([
    ['answer', 4],
    ['vote', 8],
    ['synthesis', 9],
  ] as const)(
    'preserves original reports on %s failure without retries',
    (stage, count) => {
      configure(stage);
      const result = call('-g', 'top', ...full);
      expect(result.status).toBe(1);
      expect(calls()).toHaveLength(count);
      const manifest = JSON.parse(result.stdout);
      expect(manifest.status).toBe(
        stage === 'synthesis' ? 'ranked' : 'incomplete',
      );
      expect(Boolean(manifest.ranking)).toBe(stage === 'synthesis');
      expect(existsSync(join(manifest.outputDir, 'run.json'))).toBe(true);
      expect(existsSync(join(manifest.outputDir, 'council.json'))).toBe(true);
    },
  );
});
