import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import pLimit from 'p-limit';
import { z } from 'zod';
import {
  checkReportNames,
  MAX_OUTPUT_BYTES,
  SAFE_ID_RE,
} from '../constants.js';
import type {
  Config,
  MinimalPlan,
  ReadOnlyLevel,
  RunManifest,
  ToolReport,
} from '../types.js';
import {
  assignments,
  chairPrompt,
  consensus,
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
import { promptDigest } from './prompt-builder.js';
import { shutdown } from './timing.js';

const savedRun = z.object({
  rounds: z.never().optional(),
  promptSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  prompt: z.string().optional(),
  promptSource: z.enum(['inline', 'file', 'stdin']).optional(),
  slug: z.string().optional(),
  tools: z.array(
    z.object({
      toolId: z.string(),
      status: z.string(),
      outputTruncated: z.boolean().optional(),
      outputSha256: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
    }),
  ),
});

// Never follow paths or select recipients from untrusted run metadata.
export function savedAnswers(
  folder: string,
  ids: string[],
  allowUnverified = false,
) {
  const data = savedRun.safeParse(
    JSON.parse(readCatalogFile(join(folder, 'run.json'), 1024 * 1024)),
  );
  if (!data.success) throw new Error('Expected a single-round run directory.');
  // Even an unselected legacy author could have overwritten prompt.md.
  checkReportNames(data.data.tools.map((report) => report.toolId));
  const question = readCatalogFile(join(folder, 'prompt.md'), 4 * 1024 * 1024);
  const { promptSha256, prompt, promptSource, slug } = data.data;
  if (!question.trim()) throw new Error('Empty saved question.');
  if (promptSha256) {
    if (promptDigest(question) !== promptSha256)
      throw new Error('Saved prompt.md differs from the original question.');
  } else {
    // Older runs could reuse a folder for any -f input without updating
    // prompt.md. Only accept canonical inputs or a matching generated run.
    const generated =
      slug &&
      /^\d{10}-[a-z0-9-]+$/.test(slug) &&
      (basename(folder) === slug ||
        (basename(folder).startsWith(`${slug}-`) &&
          /^[a-zA-Z0-9]{6}$/.test(basename(folder).slice(slug.length + 1))));
    if (
      !promptSource ||
      (promptSource === 'file' &&
        prompt !== 'file:prompt.md' &&
        prompt !== 'Council question (prompt.md)' &&
        !generated)
    )
      throw new Error(
        'Ambiguous legacy question. Run again with a fresh prompt.md.',
      );
  }
  const answers = new Map<string, string>();
  const hashed = data.data.tools.some((tool) => tool.outputSha256);
  if (hashed !== Boolean(promptSha256))
    throw new Error('Incomplete saved checksums. Start a new run.');
  if (!hashed) {
    if (!allowUnverified)
      throw new Error(
        'Saved evidence lacks checksums. Start a new run or verify the files and use --allow-unverified.',
      );
    process.stderr.write(
      'Legacy run without complete checksums. Verify its contents before reuse.\n',
    );
  }
  for (const id of ids) {
    if (!SAFE_ID_RE.test(id)) throw new Error('Invalid saved profile ID.');
    const reports = data.data.tools.filter((t) => t.toolId === id);
    if (reports.length !== 1 || reports[0].status !== 'success')
      throw new Error(`Expected one successful saved answer for ${id}.`);
    const text = readCatalogFile(join(folder, `${id}.md`), MAX_OUTPUT_BYTES);
    if (
      reports[0].outputTruncated ||
      text.endsWith('\n[output truncated at 10MB]')
    )
      throw new Error(`Incomplete saved answer for ${id}. Start a new run.`);
    const digest = reports[0].outputSha256;
    if (hashed && promptDigest(text) !== digest)
      throw new Error(
        `Saved answer for ${id} has changed. Restore the original or start a new run.`,
      );
    if (!text.trim()) throw new Error(`Empty saved answer for ${id}.`);
    answers.set(id, text);
  }
  return { answers, question };
}

export interface CouncilPlan {
  minimal?: MinimalPlan;
  members: string[];
  voters: string[];
  answerOnly?: string[];
  chair?: string;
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
type Evidence = ReturnType<typeof councilPrompt>['context'] & {
  feedbackTruncated?: string[];
};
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
  status: 'incomplete' | 'ranked' | 'awaiting-host' | 'success';
  launchedCalls: number;
  answers: ToolReport[];
  ballots: Ballot[];
  ranking?: Ranking;
  consensus?: string;
  handoff?: { file: string; order: string[]; context: Evidence };
  synthesis?: { order: string[]; report: ToolReport; context: Evidence };
  reason?: string;
}

// Keep raw model text out of terminal output. Indent reasons as literal
// Markdown so an answer cannot add links or headings to the local tally.
function summary(result: CouncilResult) {
  const lines = ['# Council', '', `Status: ${result.status}`, ''];
  lines.push(
    `CLI invocations: ${result.launchedCalls} of ${result.plan.totalCalls} planned.`,
    '',
  );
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
    if (result.consensus)
      lines.push(
        `Consensus on \`${result.consensus}\`. No additional chair request.`,
        '',
      );
    if (result.handoff)
      lines.push(
        '[Blind evidence for the host](chair.md) — final synthesis pending.',
        '',
      );
    if (result.plan.judge || result.consensus)
      lines.push('[Read the final synthesis](synthesis.md)', '');
    if (result.synthesis?.report.status === 'success')
      lines.push(
        `[Read the final synthesis](synthesis/${result.synthesis.report.toolId}.md)`,
        '',
      );
  }
  if (
    [...result.ballots, result.synthesis, result.handoff].some(
      (b) =>
        b &&
        (b.context.questionTruncated ||
          b.context.truncated.length ||
          b.context.feedbackTruncated?.length),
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
    launchedCalls: 0,
    answers: [],
    ballots: [],
  };
  const checkpoint = () => {
    safeWriteFile(
      join(outputDir, 'council.json'),
      JSON.stringify(result, null, 2),
      { mode: 0o600 },
    );
  };
  const save = () => {
    checkpoint();
    safeWriteFile(join(outputDir, 'summary.md'), summary(result), {
      mode: 0o600,
    });
    return result;
  };
  const stop = (reason: string) => {
    result.reason ??= reason;
    return save();
  };
  const limit = pLimit(config.defaults.maxParallel);
  const invoke = async (id: string, promptContent: string, folder: string) => {
    let body = '';
    const [report] = await dispatch({
      config,
      toolIds: [id],
      readOnlyPolicy: policy,
      outputDir: folder,
      promptContent,
      synthesis: true,
      council: true,
      minimal: Boolean(plan.minimal),
      onProgress: ({ event }) => {
        if (event !== 'started') return;
        result.launchedCalls++;
        // Do not wait for a whole answer or ballot batch to settle. A forced
        // exit may interrupt it. Stop queueing new work if persistence fails.
        try {
          checkpoint();
        } catch {
          result.reason = 'Failed to record a council launch.';
          shutdown.abort();
        }
      },
      onReportText: (_, text) => {
        if (text.trim()) body = text;
      },
    });
    if (report.status === 'success' && !body) {
      report.status = 'error';
      report.error = 'Empty response.';
    }
    return { report, body };
  };
  const { members, weights, budgetBytes } = plan;
  checkpoint();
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
          promptSha256: promptDigest(question),
          promptSource,
          tools: result.answers,
          minimal: plan.minimal,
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
  const folder = join(outputDir, 'ballots');
  mkdirSync(folder, { mode: 0o700 });
  const jobs = plan.judge
    ? [{ judge: plan.judge, order: shuffle(members) }]
    : assignments(members, plan.voters);
  const prompts = jobs.map(({ judge, order }) => ({
    judge,
    order,
    ...councilPrompt(
      voteInstructions(weights, Boolean(plan.judge)),
      question,
      order,
      answers,
      budgetBytes,
      plan.voters,
    ),
  }));
  // An incomplete vote cannot be ranked. Finish in-flight requests, but
  // never spend a queued call once the outcome is already known.
  let failedBallot = false;
  result.ballots = await Promise.all(
    prompts.map(({ judge, order, text, context }) =>
      limit(async (): Promise<Ballot> => {
        if (failedBallot || shutdown.signal.aborted) {
          return {
            judge,
            order,
            context,
            report: {
              toolId: judge,
              status: 'skipped',
              exitCode: 1,
              durationMs: 0,
              wordCount: 0,
              outputFile: '',
              stderrFile: '',
              error: 'Voting stopped before launch.',
            },
          };
        }
        const { report, body } = await invoke(judge, text, folder);
        const ballot = parseBallot(
          body.trim(),
          order,
          weights,
          Boolean(plan.judge),
        );
        if (!ballot) failedBallot = true;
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
  result.ranking = tally(members, votes, Boolean(plan.judge), plan.voters);
  const combined = result.ballots[0].synthesis;
  if (combined)
    safeWriteFile(join(outputDir, 'synthesis.md'), combined, { mode: 0o600 });
  // Never approve a whole answer on the strength of a truncated excerpt.
  if (
    plan.chair &&
    result.ballots.every(
      (b) => !b.context.questionTruncated && !b.context.truncated.length,
    )
  ) {
    result.consensus = consensus(result.ranking);
    if (result.consensus) {
      safeWriteFile(
        join(outputDir, 'synthesis.md'),
        answers.get(result.consensus)!,
        { mode: 0o600 },
      );
      result.status = 'success';
      return save();
    }
  }
  const writer = plan.synthesizer ?? plan.chair;
  if (writer) {
    result.status = 'ranked';
    save();
    const order = shuffle(members);
    const { text, context } = plan.chair
      ? chairPrompt(
          order,
          result.ranking,
          question,
          answers,
          votes,
          budgetBytes,
        )
      : councilPrompt(
          finalInstructions(order, result.ranking),
          question,
          order,
          answers,
          budgetBytes,
        );
    if (plan.chair === 'host') {
      const file = join(outputDir, 'chair.md');
      safeWriteFile(file, text, { mode: 0o600 });
      result.handoff = { file, order, context };
      result.status = 'awaiting-host';
      return save();
    }
    const folder = join(outputDir, 'synthesis');
    mkdirSync(folder, { mode: 0o700 });
    const { report } = await invoke(writer, text, folder);
    result.synthesis = { order, report, context };
    if (shutdown.signal.aborted)
      return stop('Final synthesis interrupted. The vote remains available.');
    if (report.status !== 'success')
      return stop('Final synthesis failed. The vote remains available.');
  }
  result.status = 'success';
  return save();
}
