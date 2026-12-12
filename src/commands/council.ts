import { resolve } from 'node:path';
import type { Command } from 'commander';
import { resolveAdapter } from '../adapters/index.js';
import { SAFE_ID_RE } from '../constants.js';
import { stricterReadOnly } from '../core/config.js';
import { parseWeights } from '../core/council.js';
import {
  type CouncilPlan,
  runCouncil,
  savedAnswers,
} from '../core/council-run.js';
import { generateSlug, resolveOutputDir } from '../core/prompt-builder.js';
import { eligibleToolIds } from '../core/read-only.js';
import { info } from '../ui/logger.js';
import {
  resolvePrompt,
  resolveReadOnlyPolicy,
  resolveTools,
} from './_run-shared.js';

interface Options {
  group?: string;
  tools?: string;
  from?: string;
  file?: string;
  weights?: string;
  judge?: string;
  synthesize?: string;
  maxCalls?: string;
  readOnly?: string;
  json?: boolean;
  dryRun?: boolean;
  outputDir?: string;
}

function describe(plan: CouncilPlan) {
  return [
    `Council: ${plan.members.join(', ')}`,
    `Up to ${plan.totalCalls} CLI invocation${plan.totalCalls === 1 ? '' : 's'} (answers ${plan.answerCalls}, ballots ${plan.ballotCalls}, separate synthesis ${plan.synthesisCalls}).`,
    plan.judge
      ? `${plan.judge} will review all answers and synthesize in one call.`
      : 'Each member will receive excerpts of all other answers.',
    ...(plan.synthesizer ? [`Final recipient: ${plan.synthesizer}.`] : []),
    `Review prompt limit: ${plan.budgetBytes} bytes each. CLI invocations and bytes do not cap provider tokens or cost.`,
  ].join('\n');
}

async function council(promptArg: string | undefined, opts: Options) {
  const cwd = process.cwd();
  if (opts.file !== undefined && (promptArg !== undefined || !opts.file))
    throw new Error('Choose a question or --file, not both.');
  if (opts.readOnly === 'off')
    throw new Error('Council requires strict or best-effort read-only mode.');
  if (
    ![opts.group, opts.tools].some((s) => s?.split(',').some((x) => x.trim()))
  )
    throw new Error('Choose council members with --tools or --group.');
  if (opts.judge !== undefined && opts.synthesize !== undefined)
    throw new Error('--judge already includes synthesis. Omit --synthesize.');
  if (
    opts.from !== undefined &&
    (!opts.from || opts.file !== undefined || promptArg !== undefined)
  )
    throw new Error('Use --from <run-directory> instead of a new question.');
  if (opts.maxCalls !== undefined && !/^(0|[1-9]\d?)$/.test(opts.maxCalls))
    throw new Error('--max-calls must be an integer from 0 to 99.');
  const weights = parseWeights(opts.weights);
  const resolved = await resolveTools({ ...opts, distinctProfiles: true }, cwd);
  if (!resolved) return;
  const { toolIds: members, config } = resolved;
  const minimum = opts.judge ? 2 : 3;
  if (members.length < minimum || members.length > 12)
    throw new Error(`Select ${minimum}–12 distinct profiles.`);
  const names = members.map((x) => x.toLowerCase());
  if (
    new Set(names).size !== names.length ||
    names.some((id) => ['prompt', 'summary', '.', '..'].includes(id))
  )
    throw new Error(
      'Council output filenames would collide. Rename the affected profiles.',
    );
  if (opts.judge && members.includes(opts.judge)) {
    process.stderr.write(
      '  The single judge is also an author and will score its own answer.\n',
    );
  }
  const requested = resolveReadOnlyPolicy(opts.readOnly, config);
  if (!requested) return;
  const policy = stricterReadOnly(
    stricterReadOnly(requested, config.defaults.readOnly),
    'bestEffort',
  );
  for (const id of new Set([...members, opts.judge, opts.synthesize])) {
    if (id === undefined) continue;
    if (!SAFE_ID_RE.test(id) || !Object.hasOwn(config.tools, id))
      throw new Error('Choose a configured council profile.');
    if (!opts.from || !opts.judge || id === opts.judge) {
      eligibleToolIds(config, [id], policy);
      const tool = config.tools[id];
      resolveAdapter(id, tool).validateRestrictedFlags?.(tool.extraFlags ?? []);
    }
  }
  const budgetBytes = Math.floor(
    Math.min(config.defaults.maxContextKb, 8) * 1024,
  );
  if (budgetBytes < 2048)
    throw new Error('Council requires maxContextKb of at least 2.');
  const answerCalls = opts.from ? 0 : members.length;
  const ballotCalls = opts.judge ? 1 : members.length;
  const synthesisCalls = opts.synthesize ? 1 : 0;
  const totalCalls = answerCalls + ballotCalls + synthesisCalls;
  const plan: CouncilPlan = {
    members,
    weights,
    budgetBytes,
    from: opts.from,
    judge: opts.judge,
    synthesizer: opts.synthesize,
    answerCalls,
    ballotCalls,
    synthesisCalls,
    totalCalls,
  };
  const preview = opts.dryRun || !Number(opts.maxCalls);
  const saved = opts.from
    ? savedAnswers(resolve(cwd, opts.from), members)
    : undefined;
  if (preview) {
    info(
      opts.json
        ? JSON.stringify({ status: 'planned', plan })
        : `${describe(plan)}\nNo calls made. To approve the plan, run with --max-calls ${totalCalls} and without --dry-run.`,
    );
    return;
  }
  if (Number(opts.maxCalls) < totalCalls)
    throw new Error(
      `Plan requires ${totalCalls} calls, above --max-calls. No calls made.`,
    );
  const question =
    saved?.question ??
    promptArg ??
    (
      await resolvePrompt(
        undefined,
        { file: opts.file, enrichStdinPrompt: false },
        cwd,
        config,
      )
    )?.promptContent;
  if (!question?.trim())
    throw new Error('Provide a nonempty question or --from <run-directory>.');
  process.stderr.write(`${describe(plan)}\n`);
  const outputDir = resolveOutputDir(
    resolve(cwd, opts.outputDir || config.defaults.outputDir),
    generateSlug('council'),
  );
  const result = await runCouncil(
    plan,
    config,
    policy,
    outputDir,
    question,
    saved?.answers ?? new Map(),
    opts.file || opts.from
      ? 'file'
      : promptArg !== undefined
        ? 'inline'
        : 'stdin',
  );
  if (opts.json) info(JSON.stringify(result));
  else {
    for (const row of result.ranking ?? [])
      info(
        `#${row.rank} ${row.author} — ${row.score}/100, first-place votes ${row.firsts}`,
      );
    if (result.reason) info(result.reason);
    info(`Council ${result.status}: ${outputDir}`);
  }
  if (result.status !== 'success') process.exitCode = 1;
}

export function registerCouncilCommand(program: Command) {
  program
    .command('council [prompt]')
    .description(
      'Plan a blind vote. No model calls unless approved with --max-calls.',
    )
    .option('-t, --tools <ids>', 'Comma-separated profile IDs')
    .option('-g, --group <name>', 'Named group of authors')
    .option('-f, --file <file>', 'Read the question from a file')
    .option(
      '--from <directory>',
      'Reuse a saved single-round run without regenerating answers',
    )
    .option(
      '--judge <profile>',
      'One blind reviewer scores and synthesizes all answers in a single call instead of peer voting',
    )
    .option(
      '--synthesize <profile>',
      'Add one anonymous synthesis after peer voting',
    )
    .option(
      '--weights <percentages>',
      'Correctness, completeness, reasoning, usefulness (default 40,25,20,15)',
    )
    .option(
      '--max-calls <count>',
      'Approve up to this many CLI invocations (default 0, plan only)',
    )
    .option(
      '--read-only <level>',
      'Request strict or best-effort read-only mode',
    )
    .option('--dry-run', 'Preview only, even with a call budget')
    .option('--json', 'Output plan or council results as JSON')
    .option('-o, --output-dir <dir>', 'Base output directory')
    .action(council);
}
