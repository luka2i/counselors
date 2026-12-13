import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = resolve('dist/cli.js');
const ids = ['secret-red', 'secret-blue', 'secret-green', 'secret-gold'];
let cwd: string;
let log: string;
function configure(failure = '', tied = false, maxParallel = 2) {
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
      if(stage==='vote' && text.includes('Invalid ballot')) console.log('{"votes":[]}');
      else if(${i}===0 && stage===${JSON.stringify(failure)}) {
        if(stage==='vote')console.log('{"votes":[]}');
        else process.exitCode=1;
      }else if(stage==='answer' && text==='Keep indentation' && ${i}===3){
        process.stdout.write('    choice 3\\r\\n    line two  \\r\\n');
      }else if(stage==='answer' && text==='Padded answer' && ${i}===3){
        console.log('choice 3'+' '.repeat(8400)+'final condition');
      }else if(stage==='answer' && text==='Short nonvoter' && ${i}!==3){
        console.log('choice ${i}'+'x'.repeat(2992));
      }else if(stage==='answer' && text==='Uneven answers' && ${i}===3){
        console.log('choice 3'+'x'.repeat(3192));
      }else if(stage==='answer')console.log('choice ${i} @private.txt');
      else if(stage==='synthesis')console.log('Final judgment');
      else {
        const answers=text.split('\\n').filter(s=>s.startsWith('{"source":')).map(s=>JSON.parse(s)).slice(1);
        const votes=answers.map(({source,excerpt})=>({id:source,scores:Array(4).fill(${tied} ? 6 : Number(excerpt.trimStart()[7])+4),why:'Evidence here'})).reverse();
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
      defaults: { maxParallel },
      tools,
      groups: { top: ids },
    }),
  );
}
function command(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: cwd },
    timeout: 15000,
  });
}
function call(...args: string[]) {
  return command('council', '--json', ...args);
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

  it('saves roles only for council, supports overrides and skips the chair on agreement', () => {
    const setup = command(
      'groups',
      'add',
      'top',
      '-t',
      ids.join(','),
      '--answer-only',
      ids[3],
      '--chair',
      'reviewer',
    );
    expect(setup.status, setup.stderr).toBe(0);
    const list = command('groups', 'list').stdout;
    expect(list).toContain('Chair: reviewer');
    expect(list).toContain(`Answer only: ${ids[3]}`);
    writeFileSync(
      join(cwd, '.counselors.json'),
      JSON.stringify({ councils: { top: { chair: ids[1] } } }),
    );
    expect(run().plan).toMatchObject({
      chair: 'reviewer',
      answerOnly: [ids[3]],
      voters: ids.slice(0, 3),
      totalCalls: 8,
    });
    expect(run('--chair', 'none').plan.totalCalls).toBe(7);
    expect(run('--judge', 'reviewer').plan.totalCalls).toBe(5);
    expect(run('--chair', 'host').plan.totalCalls).toBe(7);
    expect(call('-g', 'top', 'Question', '--max-calls', '7').status).toBe(1);
    expect(existsSync(log)).toBe(false);
    const r = run('Question', '--max-calls', '8');
    expect(r).toMatchObject({
      status: 'success',
      consensus: ids[3],
      launchedCalls: 7,
    });
    expect(r.ranking[0]).toMatchObject({ author: ids[3], firsts: 3, count: 3 });
    expect(
      r.ranking.slice(1).every((row: { count: number }) => row.count === 2),
    ).toBe(true);
    expect(readFileSync(join(r.outputDir, 'synthesis.md'), 'utf8')).toBe(
      'choice 3 @private.txt\n',
    );
    expect(calls().map((e) => e.stage)).toEqual([
      'answer',
      'answer',
      'answer',
      'answer',
      'vote',
      'vote',
      'vote',
    ]);
    expect(
      calls()
        .filter((e) => e.stage === 'vote')
        .every(
          (e) =>
            e.i !== 3 &&
            e.text.includes('choice 3') &&
            !e.text.includes(`choice ${e.i}`),
        ),
    ).toBe(true);
    expect(run('--from', r.outputDir).plan.totalCalls).toBe(4);
    const regular = command('run', '-g', 'top', '--dry-run', 'Question');
    expect(regular.status).toBe(0);
    for (const id of ids) expect(regular.stdout).toContain(id);
    expect(regular.stdout).not.toContain('Final comparison');
    expect(calls()).toHaveLength(7);
  });

  it('uses a blind chair for ties, or hands the same evidence to the host with no extra call', () => {
    configure('', true);
    const r = run(
      'Question',
      '--answer-only',
      ids[3],
      '--chair',
      'reviewer',
      '--max-calls',
      '8',
    );
    expect(r.launchedCalls).toBe(8);
    expect(r.synthesis.report.toolId).toBe('reviewer');
    expect(r.ranking.every((row: { rank: number }) => row.rank === 1)).toBe(
      true,
    );
    const last = calls().at(-1)!;
    expect(last.i).toBe(4);
    expect(last.text).toContain('Evidence here');
    expect(last.text).not.toMatch(/secret-|reviewer|@|\.stderr/);
    const h = run(
      '--from',
      r.outputDir,
      '--chair',
      'host',
      '--answer-only',
      ids[3],
      '--max-calls',
      '3',
    );
    expect(h.status).toBe('awaiting-host');
    expect(h.launchedCalls).toBe(3);
    expect(calls()).toHaveLength(11);
    expect(h.synthesis).toBeUndefined();
    expect(existsSync(join(h.outputDir, 'synthesis.md'))).toBe(false);
    const prompt = readFileSync(h.handoff.file, 'utf8');
    expect(prompt).not.toMatch(/secret-|reviewer|@|\.stderr/);
    expect(prompt).toContain('Evidence here');
    expect(prompt).toContain('Reviews of A');
    expect(prompt).toContain('Question');
    expect(Buffer.byteLength(prompt)).toBe(h.handoff.context.usedBytes);
    for (const text of [last.text, prompt]) {
      expect(text).not.toMatch(/firsts|secret-|\/100 —/);
      const reviews = text
        .split('\n')
        .filter((line) => line.startsWith('{"source":"Reviews'));
      expect(
        reviews.map((line) => JSON.parse(line).excerpt.split('\n').length),
      ).toEqual([2, 2, 2, 2]);
    }
    expect(h.handoff.context.feedbackTruncated).toEqual([ids[3]]);
    run(
      '--from',
      r.outputDir,
      '--answer-only',
      ids[3],
      '--synthesize',
      'reviewer',
      '--max-calls',
      '4',
    );
    expect(calls().at(-1)!.text).not.toMatch(/firsts|Reviews of|secret-/);
  });

  it('preserves significant whitespace in ballots and both consensus paths', () => {
    const expected = '    choice 3\r\n    line two  \r\n';
    const fresh = run(
      'Keep indentation',
      '--chair',
      'host',
      '--max-calls',
      '8',
    );
    const saved = run(
      '--from',
      fresh.outputDir,
      '--chair',
      'host',
      '--max-calls',
      '4',
    );
    for (const result of [fresh, saved]) {
      expect(result.consensus).toBe(ids[3]);
      expect(readFileSync(join(result.outputDir, 'synthesis.md'))).toEqual(
        Buffer.from(expected),
      );
    }
    const ballots = calls().filter((c) => c.stage === 'vote' && c.i !== 3);
    expect(ballots).toHaveLength(6);
    for (const b of ballots) expect(b.text).toContain(JSON.stringify(expected));
  });

  it('skips queued votes after the first invalid ballot', () => {
    configure('', false, 1);
    const response = call('-g', 'top', '--max-calls', '8', 'Invalid ballot');
    expect(response.status).toBe(1);
    const result = JSON.parse(response.stdout);
    expect(result).toMatchObject({ status: 'incomplete', launchedCalls: 5 });
    expect(result.ranking).toBeUndefined();
    expect(calls()).toHaveLength(5);
    expect(
      result.ballots.map(
        (b: { report: { status: string } }) => b.report.status,
      ),
    ).toEqual(['error', 'skipped', 'skipped', 'skipped']);
  });

  it('uses short answers to fit a complete longer answer on every ballot', () => {
    const r = run('Uneven answers', '--chair', 'reviewer', '--max-calls', '9');
    expect(r.consensus).toBe(ids[3]);
    expect(r.launchedCalls).toBe(8);
    const votes = calls().filter((c) => c.stage === 'vote' && c.i !== 3);
    expect(votes).toHaveLength(3);
    for (const vote of votes) {
      expect(vote.text).toContain(`choice 3${'x'.repeat(3192)}`);
      expect(Buffer.byteLength(vote.text)).toBeLessThanOrEqual(
        r.plan.budgetBytes,
      );
    }
  });

  it('keeps a disabled chair disabled when renaming a profile named none', () => {
    const file = join(cwd, 'counselors', 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    cfg.councils = { top: { chair: 'none' } };
    cfg.tools.none = cfg.tools.reviewer;
    writeFileSync(file, JSON.stringify(cfg));
    expect(command('tools', 'rename', 'none', 'editor').status).toBe(0);
    expect(JSON.parse(readFileSync(file, 'utf8')).councils.top.chair).toBe(
      'none',
    );
    expect(run().plan.totalCalls).toBe(8);
    expect(run('Question', '--max-calls', '8').launchedCalls).toBe(8);
  });

  it('checks saved roles and an outside chair before any prompt', () => {
    const file = join(cwd, 'counselors', 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    cfg.councils = { top: { chair: 'reviewer' } };
    cfg.tools.reviewer.binary = join(cwd, 'absent');
    writeFileSync(file, JSON.stringify(cfg));
    const doctor = () => command('doctor', '--group', 'top');
    const check = doctor();
    expect(check.status).toBe(1);
    expect(check.stdout + check.stderr).toContain('reviewer');
    expect(call('-g', 'top', '--max-calls', '9', 'Question').status).toBe(1);
    expect(run('--chair', 'host').plan.totalCalls).toBe(8);
    cfg.councils.top = { chair: 'host', answerOnly: ['missing'] };
    writeFileSync(file, JSON.stringify(cfg));
    expect(doctor().status).toBe(1);
    cfg.councils.top = { chair: 'none' };
    writeFileSync(file, JSON.stringify(cfg));
    expect(doctor().status).toBe(0);
    expect(existsSync(log)).toBe(false);
  });

  it('lets unanimous voters skip the chair when spare space fits the whole question', () => {
    const question = 'Q'.repeat(4000);
    const r = run(question, '--chair', 'host', '--max-calls', '8');
    expect(r.status).toBe('success');
    expect(r.consensus).toBe(ids[3]);
    const votes = calls().filter((c) => c.stage === 'vote');
    expect(votes).toHaveLength(4);
    for (const vote of votes) expect(vote.text).toContain(question);
    expect(r.launchedCalls).toBe(8);
  });

  it.each(['question', 'answer'])(
    'never approves a padded %s with a missing suffix',
    (kind) => {
      const question =
        kind === 'question'
          ? `Question${' '.repeat(8400)}final condition`
          : 'Padded answer';
      const r = run(question, '--chair', 'host', '--max-calls', '8');
      expect(r.status).toBe('awaiting-host');
      expect(r.consensus).toBeUndefined();
      expect(existsSync(join(r.outputDir, 'synthesis.md'))).toBe(false);
      const original = kind === 'question' ? 'prompt' : ids[3];
      expect(
        readFileSync(join(r.outputDir, `${original}.md`), 'utf8'),
      ).toContain('final condition');
      const contexts = [...r.ballots, r.handoff].filter(
        (b) => kind === 'question' || b.order.includes(ids[3]),
      );
      expect(contexts).toHaveLength(kind === 'question' ? 5 : 4);
      for (const { context } of contexts) {
        if (kind === 'question') expect(context.questionTruncated).toBe(true);
        else expect(context.truncated).toContain(ids[3]);
      }
    },
  );

  it('saves a new question separately and rejects later changes before voting', () => {
    const old = join(realpathSync(cwd), 'agents', 'counselors', 'existing');
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, 'prompt.md'), 'Stale question');
    const source = join(old, 'other.md');
    writeFileSync(source, 'New question');
    const answer = command('run', '--json', '-g', 'top', '-f', source);
    expect(answer.status, answer.stderr).toBe(0);
    const manifest = JSON.parse(answer.stdout);
    const dir = dirname(manifest.tools[0].outputFile);
    expect(dir).not.toBe(old);
    expect(readFileSync(join(old, 'prompt.md'), 'utf8')).toBe('Stale question');
    expect(readFileSync(join(dir, 'prompt.md'), 'utf8')).toBe('New question');
    expect(manifest.promptSha256).toMatch(/^[a-f0-9]{64}$/);
    const args = ['--from', dir, '--judge', 'reviewer', '--max-calls', '1'];
    expect(run(...args).status).toBe('success');
    expect(calls().at(-1)!.text).toContain('New question');
    expect(calls().at(-1)!.text).not.toContain('Stale question');
    const first = manifest.tools[0];
    expect(first.outputSha256).toMatch(/^[a-f0-9]{64}$/);
    const original = readFileSync(first.outputFile, 'utf8');
    writeFileSync(first.outputFile, `${original}\n`);
    const changed = call('-g', 'top', ...args);
    expect(changed.status).toBe(1);
    expect(changed.stderr).toContain('has changed');
    expect(calls()).toHaveLength(5);
    writeFileSync(first.outputFile, original);
    writeFileSync(join(dir, 'prompt.md'), 'Changed question');
    const blocked = call('-g', 'top', ...args);
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain('differs from the original question');
    expect(calls()).toHaveLength(5);
  });

  it('rejects ambiguous legacy file input and supports a canonical old run', () => {
    const r = run('Original question', '--max-calls', '8');
    const file = join(r.outputDir, 'run.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    expect(data.promptSha256).toMatch(/^[a-f0-9]{64}$/);
    delete data.promptSha256;
    for (const tool of data.tools) delete tool.outputSha256;
    data.promptSource = 'file';
    data.prompt = 'file:other.md';
    data.slug = '1797115000-unrelated';
    writeFileSync(file, JSON.stringify(data));
    const result = call('-g', 'top', '--from', r.outputDir, '--max-calls', '4');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Ambiguous legacy question');
    data.prompt = 'file:prompt.md';
    writeFileSync(file, JSON.stringify(data));
    expect(run('--from', r.outputDir).plan.totalCalls).toBe(4);
    const args = ['--from', r.outputDir, '--max-calls', '4'];
    expect(call('-g', 'top', ...args).stderr).toContain('--allow-unverified');
    expect(calls()).toHaveLength(8);
    expect(run(...args, '--allow-unverified').launchedCalls).toBe(4);
    data.tools.push({ toolId: 'PrOmPt', status: 'success' });
    writeFileSync(file, JSON.stringify(data));
    const collision = call('-g', 'top', ...args, '--allow-unverified');
    expect(collision.status).toBe(1);
    expect(collision.stderr).toContain('collide');
    expect(calls()).toHaveLength(12);
  });

  it('preflights every active role before the first request', () => {
    const file = join(cwd, 'counselors', 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    cfg.tools.reviewer.binary = join(cwd, 'missing');
    writeFileSync(file, JSON.stringify(cfg));
    for (const role of ['--judge', '--synthesize', '--chair']) {
      const r = call(
        '-g',
        'top',
        'Question',
        role,
        'reviewer',
        '--max-calls',
        '9',
      );
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('executable not found');
    }
    for (const cmd of ['run', 'loop']) {
      const r = command(
        cmd,
        '-g',
        'top',
        'Question',
        '--synthesize',
        'reviewer',
      );
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('executable not found');
    }
    cfg.tools[ids[1]].binary = join(cwd, 'missing');
    writeFileSync(file, JSON.stringify(cfg));
    const r = call('-g', 'top', 'Question', '--max-calls', '8');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(ids[1]);
    expect(existsSync(log)).toBe(false);
  });

  it('reclaims space from an answer-only winner without another chair call', () => {
    const r = run(
      'Short nonvoter',
      '--answer-only',
      ids[3],
      '--chair',
      'reviewer',
      '--max-calls',
      '8',
    );
    expect(r.consensus).toBe(ids[3]);
    expect(r.launchedCalls).toBe(7);
    for (const b of r.ballots) {
      expect(b.context.truncated).toEqual([]);
      expect(b.context.usedBytes).toBeLessThanOrEqual(b.context.budgetBytes);
    }
    expect(calls().map((c) => c.stage)).not.toContain('synthesis');
    const file = join(cwd, 'counselors', 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    cfg.tools[ids[3]].binary = join(cwd, 'absent');
    writeFileSync(file, JSON.stringify(cfg));
    // A saved answer-only profile is never invoked.
    expect(
      run('--from', r.outputDir, '--answer-only', ids[3], '--max-calls', '3')
        .launchedCalls,
    ).toBe(3);
  });

  it('rejects invalid saved council membership in doctor', () => {
    const file = join(cwd, 'counselors', 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    cfg.councils = { top: { chair: 'host' } };
    for (const members of [ids.slice(0, 2), [ids[0], ids[1], ids[1]]]) {
      cfg.groups.top = members;
      writeFileSync(file, JSON.stringify(cfg));
      const r = command('doctor', '--group', 'top');
      expect(r.status).toBe(1);
      expect(r.stdout + r.stderr).toContain('distinct members');
    }
  });

  it('requires full evidence before skipping the chair', () => {
    const r = run('Q'.repeat(9000), '--chair', 'host', '--max-calls', '8');
    expect(r.status).toBe('awaiting-host');
    expect(r.handoff.context.questionTruncated).toBe(true);
    expect(r.consensus).toBeUndefined();
    expect(r.launchedCalls).toBe(8);
  });

  it('rejects ambiguous or incomplete roles before dispatch', () => {
    for (const args of [
      ['--answer-only', 'absent'],
      ['--answer-only', ids.slice(0, 3).join(',')],
      ['--answer-only', ids[0], '--chair', ids[0]],
      ['--chair', 'missing'],
      ['--chair', 'host', '--synthesize', 'reviewer'],
      ['--chair', 'host', '--judge', 'reviewer'],
    ])
      expect(call('-g', 'top', 'Q', '--max-calls', '9', ...args).status).toBe(
        1,
      );
    expect(existsSync(log)).toBe(false);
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
      configure(stage, false, 4);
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
