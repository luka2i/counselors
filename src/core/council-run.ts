import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import pLimit from 'p-limit';
import { z } from 'zod';
import { resolveAdapter } from '../adapters/index.js';
import { SAFE_ID_RE } from '../constants.js';
import type {
  Config,
  ReadOnlyLevel,
  RunManifest,
  ToolReport,
} from '../types.js';
import { warn } from '../ui/logger.js';
import { prepareReviewFiles } from './comparison.js';
import {
  assignments,
  councilPrompt,
  finalInstructions,
  parseBallot,
  type Ranking,
  shuffle,
  tally,
  type Votes,
  voteInstructions,
} from './council.js';
import { dispatch } from './dispatcher.js';
import { safeWriteFile } from './fs-utils.js';
import { readCatalogFile } from './model-sources.js';
import { shutdown } from './timing.js';

const savedRun = z.object({
  rounds: z.never().optional(),
  tools: z.array(z.object({ toolId: z.string(), status: z.string() })),
});

// Never follow paths or select recipients from untrusted run metadata.
export function savedAnswers(folder: string, ids: string[]) {
  const data = savedRun.safeParse(
    JSON.parse(readCatalogFile(join(folder, 'run.json'), 1024 * 1024)),
  );
  if (!data.success) throw new Error('Expected a single-round run directory.');
  const answers = new Map<string, string>();
  for (const id of ids) {
    if (!SAFE_ID_RE.test(id)) throw new Error('Invalid saved profile ID.');
    const reports = data.data.tools.filter((t) => t.toolId === id);
    if (reports.length !== 1 || reports[0].status !== 'success')
      throw new Error(`Expected one successful saved answer for ${id}.`);
    const text = readCatalogFile(
      join(folder, `${id}.md`),
      4 * 1024 * 1024,
    ).trim();
    if (!text) throw new Error(`Empty saved answer for ${id}.`);
    answers.set(id, text);
  }
  return {
    answers,
    question: readCatalogFile(join(folder, 'prompt.md'), 4 * 1024 * 1024),
  };
}

export interface CouncilPlan {
  members: string[];
  weights: number[];
  budgetBytes: number;
  from?: string;
  judge?: string;
  synthesizer?: string;
  answerCalls: number;
  ballotCalls: number;
  synthesisCalls: number;
  totalCalls: number;
}
type Evidence = ReturnType<typeof councilPrompt>['context'];
interface Ballot {
  judge: string;
  order: string[];
  report: ToolReport;
  context: Evidence;
  votes?: Votes;
  synthesis?: string;
}
interface CouncilResult {
  plan: CouncilPlan;
  outputDir: string;
  status: 'incomplete' | 'ranked' | 'success';
  answers: ToolReport[];
  ballots: Ballot[];
  ranking?: Ranking;
  synthesis?: { order: string[]; report: ToolReport; context: Evidence };
  reason?: string;
}

// Keep raw model text out of terminal output. Indent reasons as literal
// Markdown so an answer cannot add links or headings to the local tally.
function summary(result: CouncilResult) {
  const lines = ['# Council', '', `Status: ${result.status}`, ''];
  if (result.reason) lines.push(result.reason, '');
  if (result.ranking) {
    lines.push(
      '| Rank | Profile | Score / 100 | First votes | Reviews |',
      '| --- | --- | ---: | ---: | ---: |',
    );
    for (const row of result.ranking)
      lines.push(
        `| ${row.rank} | \`${row.author}\` | ${row.score} | ${row.firsts} | ${row.count} |`,
      );
    lines.push('', '## Evidence by answer', '');
    for (const { author } of result.ranking) {
      lines.push(`### \`${author}\``, '');
      for (const ballot of result.ballots) {
        const vote = ballot.votes?.find((v) => v.author === author);
        if (vote)
          lines.push(
            `    ${vote.points / 10}/100 — ${vote.why.replace(/\s+/g, ' ')}`,
            '',
          );
      }
    }
    if (result.plan.judge)
      lines.push('[Read the final synthesis](synthesis.md)', '');
    if (result.synthesis?.report.status === 'success')
      lines.push(
        `[Read the final synthesis](synthesis/${result.synthesis.report.toolId}.md)`,
        '',
      );
  }
  if (
    [...result.ballots, result.synthesis].some(
      (b) => b && (b.context.questionTruncated || b.context.truncated.length),
    )
  )
    lines.push(
      'Some evidence was truncated. See council.json for details.',
      '',
    );
  return lines.join('\n');
}

export async function runCouncil(
  plan: CouncilPlan,
  config: Config,
  policy: ReadOnlyLevel,
  outputDir: string,
  question: string,
  answers: Map<string, string>,
  promptSource: RunManifest['promptSource'],
) {
  const result: CouncilResult = {
    plan,
    outputDir,
    status: 'incomplete',
    answers: [],
    ballots: [],
  };
  const save = () => {
    safeWriteFile(
      join(outputDir, 'council.json'),
      JSON.stringify(result, null, 2),
      { mode: 0o600 },
    );
    safeWriteFile(join(outputDir, 'summary.md'), summary(result), {
      mode: 0o600,
    });
    return result;
  };
  const stop = (reason: string) => {
    result.reason = reason;
    return save();
  };
  const limit = pLimit(config.defaults.maxParallel);
  const invoke = async (id: string, promptContent: string, folder: string) => {
    const cwd = mkdtempSync(join(tmpdir(), 'counselors-council-'));
    try {
      const adapter = resolveAdapter(id, config.tools[id]);
      const promptFilePath = prepareReviewFiles(cwd, adapter.id, promptContent);
      let body = '';
      const [report] = await dispatch({
        config,
        toolIds: [id],
        readOnlyPolicy: policy,
        outputDir: folder,
        cwd,
        promptFilePath,
        promptContent,
        synthesis: true,
        council: true,
        onReportText: (_, text) => {
          body = text.trim();
        },
      });
      if (report.status === 'success' && !body) {
        report.status = 'error';
        report.error = 'Empty response.';
      }
      return { report, body };
    } finally {
      try {
        rmSync(cwd, { recursive: true, force: true });
      } catch {
        warn('Could not remove a temporary council directory.');
      }
    }
  };
  const { members, weights, budgetBytes } = plan;
  if (!plan.from) {
    safeWriteFile(join(outputDir, 'prompt.md'), question, { mode: 0o600 });
    result.answers = await Promise.all(
      members.map((id) =>
        limit(async () => {
          const { report, body } = await invoke(id, question, outputDir);
          if (body) answers.set(id, body);
          return report;
        }),
      ),
    );
    safeWriteFile(
      join(outputDir, 'run.json'),
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          slug: basename(outputDir),
          prompt: 'Council question (prompt.md)',
          promptSource,
          tools: result.answers,
          readOnlyPolicy: policy,
        } satisfies RunManifest,
        null,
        2,
      ),
      { mode: 0o600 },
    );
  }
  if (answers.size !== members.length || shutdown.signal.aborted)
    return stop('Incomplete answer round. No votes requested.');
  save();
  // A serialized review cannot contain more UTF-16 units than its byte
  // budget. Keep one extra unit so reportRecord still marks clipped data.
  for (const [id, text] of answers)
    answers.set(id, text.slice(0, budgetBytes + 1));
  question = question.trim().slice(0, budgetBytes + 1);
  const folder = join(outputDir, 'ballots');
  mkdirSync(folder, { mode: 0o700 });
  const jobs = plan.judge
    ? [{ judge: plan.judge, order: shuffle(members) }]
    : assignments(members);
  const prompts = jobs.map(({ judge, order }) => ({
    judge,
    order,
    ...councilPrompt(
      voteInstructions(weights, Boolean(plan.judge)),
      question,
      order,
      answers,
      budgetBytes,
    ),
  }));
  result.ballots = await Promise.all(
    prompts.map(({ judge, order, text, context }) =>
      limit(async () => {
        const { report, body } = await invoke(judge, text, folder);
        const ballot = parseBallot(body, order, weights, Boolean(plan.judge));
        if (!ballot && report.status === 'success') {
          report.status = 'error';
          report.error = 'Invalid or incomplete ballot.';
        }
        return { judge, order, context, report, ...ballot };
      }),
    ),
  );
  const votes = result.ballots.flatMap((b) => (b.votes ? [b.votes] : []));
  if (votes.length !== jobs.length || shutdown.signal.aborted)
    return stop('Incomplete or invalid ballots. No ranking or final request.');
  result.ranking = tally(members, votes, Boolean(plan.judge));
  const combined = result.ballots[0].synthesis;
  if (combined)
    safeWriteFile(join(outputDir, 'synthesis.md'), combined, { mode: 0o600 });
  if (plan.synthesizer) {
    result.status = 'ranked';
    save();
    const order = shuffle(members);
    const { text, context } = councilPrompt(
      finalInstructions(order, result.ranking),
      question,
      order,
      answers,
      budgetBytes,
    );
    const folder = join(outputDir, 'synthesis');
    mkdirSync(folder, { mode: 0o700 });
    const { report } = await invoke(plan.synthesizer, text, folder);
    result.synthesis = { order, report, context };
    if (report.status !== 'success')
      return stop('Final synthesis failed. The vote remains available.');
  }
  result.status = 'success';
  return save();
}
