import { resolve } from 'node:path';
import type { Command } from 'commander';
import { resolveAdapter } from '../adapters/index.js';
import { SAFE_ID_RE } from '../constants.js';
import { stricterReadOnly } from '../core/config.js';
import { parseWeights } from '../core/council.js';
import {
  councilRoles,
  groupRoles,
  type RoleOptions,
} from '../core/council-roles.js';
import {
  type CouncilPlan,
  runCouncil,
  savedAnswers,
} from '../core/council-run.js';
import { pinExecutables } from '../core/discovery.js';
import {
  type MinimalOptions,
  minimalFlags,
  prepareMinimal,
} from '../core/minimal.js';
import { generateSlug, resolveOutputDir } from '../core/prompt-builder.js';
import { eligibleToolIds } from '../core/read-only.js';
import { info } from '../ui/logger.js';
import {
  resolvePrompt,
  resolveReadOnlyPolicy,
  resolveTools,
} from './_run-shared.js';

interface Options extends RoleOptions, MinimalOptions {
  group?: string;
  tools?: string;
  from?: string;
  allowUnverified?: boolean;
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
    ...(plan.minimal
      ? ['Minimal mode uses isolated workspaces for all model calls.']
      : []),
    `Up to ${plan.totalCalls} CLI invocation${plan.totalCalls === 1 ? '' : 's'} (answers ${plan.answerCalls}, ballots ${plan.ballotCalls}, separate synthesis ${plan.synthesisCalls}).`,
    plan.judge
      ? `${plan.judge} will review all answers and synthesize in one call.`
      : `Each voter receives the other answers. Voters: ${plan.voters.join(', ')}.`,
    ...(plan.answerOnly?.length
      ? [`Answer only: ${plan.answerOnly.join(', ')}.`]
      : []),
    ...(plan.chair
      ? [
          plan.chair === 'host'
            ? 'If unresolved, prepare chair.md for the caller without another invocation.'
            : `If unresolved, send anonymous answers and votes to ${plan.chair}.`,
        ]
      : []),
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
  if (
    opts.judge !== undefined &&
    (opts.answerOnly !== undefined || opts.chair !== undefined)
  )
    throw new Error(
      '--judge cannot be combined with --answer-only or --chair.',
    );
  if (opts.chair !== undefined && opts.synthesize !== undefined)
    throw new Error(
      'Choose --chair for disagreements or --synthesize for an unconditional final writer.',
    );
  if (opts.judge !== undefined && opts.synthesize !== undefined)
    throw new Error('--judge already includes synthesis. Omit --synthesize.');
  if (
    opts.from !== undefined &&
    (!opts.from || opts.file !== undefined || promptArg !== undefined)
  )
    throw new Error('Use --from <run-directory> instead of a new question.');
  if (opts.allowUnverified && !opts.from)
    throw new Error('--allow-unverified requires --from.');
  if (opts.maxCalls !== undefined && !/^(0|[1-9]\d?)$/.test(opts.maxCalls))
    throw new Error('--max-calls must be an integer from 0 to 99.');
  const weights = parseWeights(opts.weights);
  const resolved = await resolveTools({ ...opts, distinctProfiles: true }, cwd);
  if (!resolved) return;
  const { toolIds: members } = resolved;
  const minimum = opts.judge ? 2 : 3;
  if (members.length < minimum || members.length > 12)
    throw new Error(`Select ${minimum}–12 distinct profiles.`);
  const names = members.map((x) => x.toLowerCase());
  if (opts.judge && members.includes(opts.judge)) {
    process.stderr.write(
      '  The single judge is also an author and will score its own answer.\n',
    );
  }
  const { chair, answerOnly } =
    opts.judge !== undefined
      ? {}
      : councilRoles(
          resolved.config,
          members,
          {
            ...opts,
            chair: opts.synthesize !== undefined ? 'none' : opts.chair,
          },
          groupRoles(resolved.config, opts.group),
        );
  const voters = opts.judge
    ? [opts.judge]
    : members.filter((id) => !answerOnly?.includes(id));
  const finalWriter = opts.synthesize ?? (chair === 'host' ? undefined : chair);
  if (
    !opts.from &&
    ((chair === 'host' && names.includes('chair')) ||
      ((chair || opts.judge) && names.includes('synthesis')))
  )
    throw new Error('A profile name conflicts with a council output file.');
  if (opts.synthesize && answerOnly?.includes(opts.synthesize))
    throw new Error('An answer-only profile cannot be the final writer.');
  const requested = resolveReadOnlyPolicy(opts.readOnly, resolved.config);
  if (!requested) return;
  const policy = stricterReadOnly(
    stricterReadOnly(requested, resolved.config.defaults.readOnly),
    'bestEffort',
  );
  for (const id of new Set([...members, opts.judge, finalWriter])) {
    if (id === undefined) continue;
    if (!SAFE_ID_RE.test(id) || !Object.hasOwn(resolved.config.tools, id))
      throw new Error('Choose a configured council profile.');
    if (!opts.from || voters.includes(id) || id === finalWriter) {
      eligibleToolIds(resolved.config, [id], policy);
      const tool = resolved.config.tools[id];
      resolveAdapter(id, tool).validateRestrictedFlags?.(tool.extraFlags ?? []);
    }
  }
  const recipients = [...(opts.from ? [] : members), ...voters];
  if (finalWriter) recipients.push(finalWriter);
  const { minimal, config } = prepareMinimal(
    pinExecutables(resolved.config, recipients),
    recipients,
    opts,
  );
  const budgetBytes = Math.floor(
    Math.min(config.defaults.maxContextKb, 8) * 1024,
  );
  if (budgetBytes < 2048)
    throw new Error('Council requires maxContextKb of at least 2.');
  const answerCalls = opts.from ? 0 : members.length;
  const ballotCalls = voters.length;
  const synthesisCalls = finalWriter ? 1 : 0;
  const totalCalls = answerCalls + ballotCalls + synthesisCalls;
  const plan: CouncilPlan = {
    minimal,
    members,
    voters,
    chair,
    answerOnly,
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
    ? savedAnswers(
        resolve(cwd, opts.from),
        members,
        preview || opts.allowUnverified,
      )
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
    if (result.handoff)
      info(
        `Awaiting host synthesis. Read ${result.handoff.file} in a fresh context.`,
      );
    if (result.consensus)
      info(
        `Consensus on ${result.consensus}. Saved synthesis.md without calling the chair.`,
      );
    info(
      `Council ${result.status} (${result.launchedCalls}/${plan.totalCalls} CLI invocations): ${outputDir}`,
    );
  }
  if (result.status !== 'success' && result.status !== 'awaiting-host')
    process.exitCode = 1;
}

export function registerCouncilCommand(program: Command) {
  minimalFlags(program.command('council [prompt]'))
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
      '--allow-unverified',
      'Allow legacy --from inputs without checksums after manual verification',
    )
    .option(
      '--judge <profile>',
      'One blind reviewer scores and synthesizes all answers in a single call instead of peer voting',
    )
    .option(
      '--answer-only <ids>',
      'Authors to exclude from peer voting, separated by commas',
    )
    .option(
      '--chair <profile|host|none>',
      'Resolve disagreements with a profile, leave chair.md for the caller, or skip',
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
