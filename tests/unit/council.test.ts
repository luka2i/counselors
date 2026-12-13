import { describe, expect, it } from 'vitest';
import { getAdapter } from '../../src/adapters/index.js';
import {
  assignments,
  chairPrompt,
  consensus,
  councilPrompt,
  finalInstructions,
  parseBallot,
  parseWeights,
  tally,
  voteInstructions,
} from '../../src/core/council.js';
import type { RunRequest } from '../../src/types.js';

describe('blind council', () => {
  it('balances every column without self votes for odd and even panels', () => {
    for (let n = 3; n <= 12; n++) {
      const ids = Array.from({ length: n }, (_, i) => `member-${i}`);
      for (let attempt = 0; attempt < 5; attempt++) {
        const jobs = assignments(ids);
        expect(new Set(jobs.map((j) => j.judge))).toEqual(new Set(ids));
        for (const { judge, order } of jobs) {
          expect(order).toHaveLength(n - 1);
          expect(new Set(order)).toEqual(
            new Set(ids.filter((id) => id !== judge)),
          );
        }
        for (let i = 0; i < n - 1; i++)
          expect(new Set(jobs.map((j) => j.order[i]))).toEqual(new Set(ids));
      }
    }
  });

  it('keeps each answer in distinct slots for every subset of voters', () => {
    for (let n = 3; n <= 12; n++) {
      const ids = Array.from({ length: n }, (_, i) => `member-${i}`);
      for (let size = 2; size < n; size++) {
        const voters = ids.slice(0, size);
        const jobs = assignments(ids, voters);
        expect(new Set(jobs.map((j) => j.judge))).toEqual(new Set(voters));
        for (const id of ids) {
          const slots = jobs
            .map((j) => j.order.indexOf(id))
            .filter((i) => i >= 0);
          expect(new Set(slots).size).toBe(
            voters.includes(id) ? size - 1 : size,
          );
        }
      }
    }
  });

  it('ranks by mean and first-vote fraction across unequal review counts', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const voters = ids.slice(0, 3);
    const votes = assignments(ids, voters).map(
      ({ order }) =>
        parseBallot(
          JSON.stringify({
            votes: order.map((id, i) => ({
              id: String.fromCharCode(65 + i),
              scores: Array(4).fill(id === 'a' ? 9 : 8),
              why: 'OK',
            })),
          }),
          order,
          parseWeights(),
        )!.votes,
    );
    const rows = tally(ids, votes, false, voters);
    expect(rows[0]).toEqual({
      rank: 1,
      author: 'a',
      score: 90,
      count: 2,
      firsts: 2,
    });
    expect(consensus(rows)).toBe('a');
    expect(consensus([{ ...rows[0], firsts: 1, count: 1 }])).toBeUndefined();
    expect(consensus([{ ...rows[0], firsts: 1.5 }])).toBeUndefined();
    expect(consensus([rows[0], { ...rows[1], rank: 1 }])).toBeUndefined();
    expect(() => tally(ids, votes.slice(1), false, voters)).toThrow(
      /Incomplete/,
    );
  });

  it.each([
    [
      'multilingual comments',
      [
        'Докази 🐝 '.repeat(14),
        'Переклад '.repeat(16),
        'Точність '.repeat(14),
        'Голос '.repeat(24),
      ],
      8192,
    ],
    [
      'uneven escaped comments',
      ['@"\\'.repeat(50), 'Good', 'Clear', 'OK'],
      4096,
    ],
    [
      'a small prompt at the minimum budget',
      ['Good', 'Clear', 'Yes', 'OK'],
      2048,
    ],
  ] as const)(
    'reclaims space for %s without changing evidence',
    (_, reasons, budget) => {
      const ids = ['one', 'two', 'three', 'four'];
      const ballots = assignments(ids).map(
        ({ order }) =>
          parseBallot(
            JSON.stringify({
              votes: order.map((author, i) => ({
                id: 'ABC'[i],
                scores: [9, 9, 9, 9],
                why: reasons[ids.indexOf(author)],
              })),
            }),
            order,
            parseWeights(),
          )!.votes,
      );
      const ranking = tally(ids, ballots);
      const answers = new Map(ids.map((id) => [id, 'Текст 🐝']));
      const build = (limit: number) =>
        chairPrompt(ids, ranking, 'Питання', answers, ballots, limit);
      const { text, context } = build(budget);
      expect(context).toMatchObject({
        questionTruncated: false,
        truncated: [],
        feedbackTruncated: [],
      });
      expect(context.usedBytes).toBe(Buffer.byteLength(text));
      expect(context.usedBytes).toBeLessThanOrEqual(budget);
      expect(text).not.toMatch(/@|\uFFFD/);
      const reviews = text
        .split('\n')
        .filter((line) => line.startsWith('{"source":"Reviews'))
        .map((line) => JSON.parse(line));
      expect(reviews).toEqual(
        reasons.map((why, i) => ({
          source: `Reviews of ${'ABCD'[i]}`,
          truncated: false,
          excerpt: Array(3).fill(`90/100 — ${why.trim()}`).join('\n'),
        })),
      );
      if (context.usedBytes > 2048) {
        expect(build(context.usedBytes).text).toBe(text);
        const tight = build(context.usedBytes - 1);
        expect(tight.context.usedBytes).toBeLessThan(context.usedBytes);
        expect(tight.context.feedbackTruncated.length).toBeGreaterThan(0);
        expect(tight.text.split('\n').slice(-5)).toEqual(
          text.split('\n').slice(-5),
        );
      }
    },
  );

  it('returns spare answer bytes to the chair question before clipping it', () => {
    const ids = ['one', 'two', 'three', 'four'];
    const ballots = assignments(ids).map(
      ({ order }) =>
        parseBallot(
          JSON.stringify({
            votes: order.map((_, i) => ({
              id: 'ABC'[i],
              scores: [9, 8, 7, 6],
              why: 'a'.repeat(160),
            })),
          }),
          order,
          parseWeights(),
        )!.votes,
    );
    const question = 'Q'.repeat(1818);
    const answers = new Map(ids.map((id) => [id, 'a'.repeat(690)]));
    const { text, context } = chairPrompt(
      ids,
      tally(ids, ballots),
      question,
      answers,
      ballots,
      8192,
    );
    expect(text).toContain(question);
    expect(context).toMatchObject({
      questionTruncated: false,
      truncated: [],
      feedbackTruncated: [],
    });
    expect(context.usedBytes).toBe(Buffer.byteLength(text));
    expect(context.usedBytes).toBeLessThanOrEqual(8192);
  });

  it('uses a common question budget across unequal peer ballots with escaped text', () => {
    const ids = ['one', 'two', 'three', 'four'];
    const answers = new Map(ids.map((id, i) => [id, 'a'.repeat(2 + i * 86)]));
    const question = '🐝@"'.repeat(900);
    const questions = new Set<string>();
    for (const { order } of assignments(ids)) {
      const { text, context } = councilPrompt(
        voteInstructions(parseWeights()),
        question,
        order,
        answers,
        8192,
      );
      const line = text.split('\n').find((s) => s.startsWith('{"source":"Q"'))!;
      questions.add(line);
      expect(Buffer.byteLength(line)).toBeGreaterThan(2048);
      expect(context.usedBytes).toBeLessThanOrEqual(8192);
      expect(text).not.toMatch(/@|\uFFFD/);
    }
    expect(questions.size).toBe(1);
  });

  it('bounds escaped chair feedback without sharing vote IDs or profile names', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `author-${i}`);
    const votes = assignments(ids).map(
      ({ order }) =>
        parseBallot(
          JSON.stringify({
            votes: order.map((_, i) => ({
              id: String.fromCharCode(65 + i),
              scores: [9, 8, 6, 7],
              why: '@file 🐝'.repeat(20),
            })),
          }),
          order,
          parseWeights(),
        )!.votes,
    );
    const ranking = tally(ids, votes);
    const answers = new Map(ids.map((id) => [id, '🧩'.repeat(1000)]));
    for (const budget of [2048, 3072, 8192]) {
      const { text, context } = chairPrompt(
        ids,
        ranking,
        'Q'.repeat(5000),
        answers,
        votes,
        budget,
      );
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(budget);
      expect(context.feedbackTruncated).toEqual(ids);
      expect(text).not.toMatch(/author-|@|\uFFFD/);
      expect(context.truncated).toEqual(ids);
    }
  });

  it('serializes identical evidence regardless of neighbours, position and escaping', () => {
    const members = ['apple', 'berry', 'cherry', 'date'];
    const answers = new Map(
      members.map((id, i) => [
        id,
        i === 0 ? 'short' : '@file 🐝\n"\\'.repeat(600),
      ]),
    );
    const evidence = new Map<string, string>();
    for (const { order } of assignments(members)) {
      const { text, context } = councilPrompt(
        voteInstructions(parseWeights()),
        'Q'.repeat(5000),
        order,
        answers,
        2048,
      );
      expect(context.usedBytes).toBe(Buffer.byteLength(text));
      expect(context.usedBytes).toBeLessThanOrEqual(2048);
      expect(context.questionTruncated).toBe(true);
      expect(text).not.toMatch(/apple|berry|cherry|date|@|\uFFFD/);
      const records = text
        .split('\n')
        .slice(-3)
        .map((r) => JSON.parse(r));
      for (const [i, id] of order.entries()) {
        const { excerpt } = records[i];
        expect(excerpt.length).toBeGreaterThan(0);
        if (evidence.has(id)) expect(evidence.get(id)).toBe(excerpt);
        evidence.set(id, excerpt);
      }
    }
  });

  it('fits the largest supported council at the minimum review budget', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `author${i}`);
    const rows = ids.map((author) => ({
      author,
      score: 98.52,
      rank: 12,
      firsts: 0.123,
      count: 11,
    }));
    const answers = new Map(ids.map((id) => [id, '🐝'.repeat(800)]));
    for (const instruction of [
      finalInstructions(ids, rows),
      voteInstructions(parseWeights(), true),
    ]) {
      const p = councilPrompt(
        instruction,
        'q'.repeat(9000),
        ids,
        answers,
        2048,
      );
      expect(p.context.usedBytes).toBeLessThanOrEqual(2048);
      expect(p.context.truncated).toEqual(ids);
    }
  });

  const a = { id: 'A', scores: [10, 8, 6, 4], why: 'Evidence' };
  const b = { ...a, id: 'B' };
  const parse = (...votes: unknown[]) =>
    parseBallot(JSON.stringify({ votes }), ['red', 'blue'], parseWeights());

  it('validates the whole ballot and maps labels independently of response order', () => {
    expect(parse(b, a)?.votes[0]).toMatchObject({ author: 'red', points: 780 });
    for (const invalid of [
      a,
      { ...a, id: 'X' },
      { ...a, extra: 1 },
      { ...a, scores: [0, -1, 0, 0] },
      { ...a, why: '' },
      { ...a, why: 'x'.repeat(181) },
      { ...a, scores: [1, 2, 3, 10.5] },
      { ...a, scores: [1, 2, 3, '4'] },
    ]) {
      expect(parse(invalid, a)).toBeUndefined();
    }
    expect(parse(a)).toBeUndefined();
    expect(parse(a, b, b)).toBeUndefined();
    expect(parseBallot('invalid', [], [])).toBeUndefined();
    expect(
      parseBallot(
        JSON.stringify({ votes: [a, b] }),
        ['r', 'b'],
        parseWeights(),
        true,
      ),
    ).toBeUndefined();
  });

  it('splits ties, keeps shared ranks and refuses incomplete votes', () => {
    const ids = ['red', 'blue', 'green'];
    const votes = assignments(ids).map(
      ({ order }) =>
        parseBallot(JSON.stringify({ votes: [a, b] }), order, parseWeights())!
          .votes,
    );
    const rows = tally(ids, votes);
    for (const row of rows)
      expect(row).toMatchObject({ count: 2, rank: 1, firsts: 1, score: 78 });
    expect(() => tally(ids, votes.slice(1))).toThrow(/Incomplete/);
    expect(parseWeights('100,0,0,0')).toEqual([100, 0, 0, 0]);
    for (const bad of ['1,2,3,4', '70,10,20', '30,-10,50,30'])
      expect(() => parseWeights(bad)).toThrow();
  });

  it('uses council-only context restrictions with no authentication switches', () => {
    const req: RunRequest = {
      council: true,
      synthesis: true,
      cwd: '/tmp/isolated',
      outputDir: '/out',
      prompt: 'q',
      promptFilePath: '/tmp/isolated/prompt.md',
      toolId: 'judge',
      timeout: 60,
      readOnlyPolicy: 'bestEffort',
    };
    for (const [name, flag] of [
      ['codex', '--ephemeral'],
      ['claude', '--disable-slash-commands'],
      ['grok', '--no-memory'],
      ['antigravity', '--disable-slash-commands'],
    ]) {
      const adapter = getAdapter(name);
      const { args } = adapter.buildInvocation(req);
      expect(args).toContain(flag);
      expect(args).not.toContain('--bare');
      expect(args).not.toContain('--ignore-user-config');
      expect(
        adapter.buildInvocation({ ...req, synthesis: false, council: false })
          .args,
      ).not.toContain(flag);
    }
  });
});
