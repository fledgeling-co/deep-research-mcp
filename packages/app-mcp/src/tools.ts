/**
 * The tool table.
 *
 * **A tool description is the only documentation an agent ever reads.** It has
 * to say what the tool is for, what it costs, and what it will not do — not
 * merely restate the name. The engine's own `server.ts` records the failure
 * this discipline prevents: a `readOnlyHint: true` left on a paid tool "told
 * callers a paid call was free to retry".
 *
 * So, without exception (spec D9, AC5):
 * - the one tool that spends money says **SPENDS MONEY**, states the band, and
 *   carries `readOnlyHint: false`;
 * - every other tool carries `readOnlyHint: true`;
 * - and `tools.test.ts` asserts both over the table rather than trusting review.
 *
 * The tools are exported as data rather than registered inline, so the table can
 * be tested without starting a server.
 */

import { z } from 'zod';
import { PROVIDER_IDS, providerSchema } from '@dossier/contract';
import { UnsafeSegmentError, type DossierClient } from './client.js';
import {
  BadSlugError,
  DEFAULT_MAX_CHARS,
  MARKDOWN_KINDS,
  MAX_MAX_CHARS,
  getReport,
  isReportsFailure,
  listReports,
  readReportFile,
} from './reports.js';
import { getBudgets, getFleet, isControlFailure, preflightBudget } from './control.js';
import { createRun, getRun, isRunsFailure, listRuns, TIER_VALUES } from './runs.js';
import {
  renderBudgets,
  renderCreateRefusal,
  renderFleet,
  renderReport,
  renderReportList,
  renderRun,
  renderSpendDecision,
} from './render.js';
import { describeConfig, type AppConfig } from './config.js';

export type ToolAnnotations = {
  title: string;
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

/**
 * `execute` takes `unknown` and parses its own arguments with the very schema
 * published as `parameters`.
 *
 * The transport validates against that schema before calling, so this is the
 * second check — and it is what removes every `as` cast from this file. CP §1
 * is unambiguous that a cast is never validation, and a tool argument is
 * model-generated input, which the same section names as a trust boundary.
 */
export type ToolDefinition = {
  name: string;
  description: string;
  annotations: ToolAnnotations;
  parameters: z.ZodObject<z.ZodRawShape>;
  execute: (args: unknown) => Promise<string>;
};

export type ToolDeps = { client: DossierClient; config: AppConfig; now?: () => number };

/** The phrase `tools.test.ts` requires on every paid tool. */
export const SPENDS_MONEY = 'SPENDS MONEY';

const NO_ARGS = z.object({});

const reportIdParam = z
  .string()
  .min(1)
  .max(64)
  .describe('The report id — the tail of a report URL, as in /r/<id>. 22 characters.');

const createParams = z.object({
  question: z
    .string()
    .min(3)
    .max(20_000)
    .describe('The research question, or an already-engineered research brief.'),
  targetId: z
    .string()
    .min(1)
    .max(64)
    .describe(
      'Which machine runs it: a device id from `list_devices`, or the literal `cloud`. ' +
        'Required — the deployment does not pick for you, because the choice decides whose ' +
        'provider keys and whose budgets pay.',
    ),
  tier: z
    .enum(TIER_VALUES)
    .optional()
    .describe('fast ≈ $1-3 and 4-20 minutes; max ≈ $3-7 and 10-60 minutes, roughly double the searches.'),
  skipInterview: z
    .boolean()
    .optional()
    .describe(
      'Skip the clarifying-question interview and run with the question exactly as written. ' +
        'Default false: the interview happens BEFORE anything spends, and its answers are the ' +
        'single biggest lever on what comes back.',
    ),
});

const checkBudgetParams = z.object({
  lowUsd: z.number().min(0).max(10_000).describe('Low end of the estimate band, in dollars.'),
  highUsd: z.number().min(0).max(10_000).describe('High end of the band. This is what gets reserved.'),
  providers: z
    .array(providerSchema)
    .min(1)
    .max(16)
    .describe(`Which providers the run would spend on. One or more of: ${PROVIDER_IDS.join(', ')}.`),
});

const runIdParams = z.object({
  runId: z.string().min(1).max(64).describe('The run handle `create_research` returned.'),
});

const listRunsParams = z.object({
  limit: z.number().int().min(1).max(200).default(20).describe('How many to return. Default 20.'),
});

const reportParams = z.object({ reportId: reportIdParam });

const readFileParams = z.object({
  reportId: reportIdParam,
  file: z
    .enum(MARKDOWN_KINDS)
    .describe('`distilled` is the written report; `source` is the whole gathered record.'),
  maxChars: z
    .number()
    .int()
    .min(1_000)
    .max(MAX_MAX_CHARS)
    .default(DEFAULT_MAX_CHARS)
    .describe(`Ceiling on returned characters. Default ${DEFAULT_MAX_CHARS}.`),
});

export function buildTools(deps: ToolDeps): ToolDefinition[] {
  const { client, config } = deps;
  const now = deps.now ?? ((): number => Date.now());

  return [
    {
      name: 'create_research',
      description:
        'Start a Dossier research run on one of your machines or in the cloud. THIS SPENDS MONEY: ' +
        'a run costs roughly $1-3 (fast) or $3-7 (max), charged against the provider-key budgets on ' +
        'whichever machine executes it, and the estimate is reserved at the HIGH end of the band ' +
        'BEFORE the run starts. Returns a run handle immediately and never waits — a run takes 4-60 ' +
        'minutes and continues with or without you. If a budget would be exceeded the run is refused ' +
        'before any spend, and that refusal comes back here as a result (every offending provider, ' +
        'what remains, and the date the period resets) rather than as an error. Poll ' +
        '`get_research_status`; the report URL and its markdown files appear there when it lands. ' +
        'Call `check_budget` first if the answer would change what you do — that one is free.',
      annotations: {
        title: 'Start a research run (spends money)',
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
      parameters: createParams,
      execute: async (raw): Promise<string> => {
        const args = createParams.parse(raw);
        const result = await createRun(client, {
          question: args.question,
          targetId: args.targetId,
          ...(args.tier === undefined ? {} : { tier: args.tier }),
          ...(args.skipInterview === undefined ? {} : { skipInterview: args.skipInterview }),
        });
        if (isRunsFailure(result)) return result.message;
        if (!result.ok) return renderCreateRefusal(result.refusal);
        return [
          '**Run accepted.** Nothing is waiting on this call; the run continues on its own.',
          '',
          renderRun(result.run, now(), client),
        ].join('\n');
      },
    },

    {
      name: 'check_budget',
      description:
        'Ask whether a run of a given cost band would fit inside the per-provider-key budgets, ' +
        'BEFORE anything is spent. Free, and it reserves nothing — asking does not hold the money. ' +
        'Answers either that it fits, or every provider budget that would refuse it, with what ' +
        'remains and the date that period resets. Budgets are per key, not one global cap, so four ' +
        'keys is four independent answers.',
      annotations: { title: 'Would this run fit? (free)', readOnlyHint: true, openWorldHint: false },
      parameters: checkBudgetParams,
      execute: async (raw): Promise<string> => {
        const args = checkBudgetParams.parse(raw);
        const estimate = { lowUsd: args.lowUsd, highUsd: args.highUsd };
        const decision = await preflightBudget(client, { ...estimate, requested: args.providers });
        if (isControlFailure(decision)) return decision.message;
        return renderSpendDecision(decision, estimate);
      },
    },

    {
      name: 'get_research_status',
      description:
        'Where a run has got to. Returns its state — running, retrying, awaitingAnswer, paused, ' +
        'stalled, done, failed or cancelled — how long it has been going, its cost band, its panel ' +
        'members and, once it has landed, the published report and each of its files. There is ' +
        'deliberately NO progress percentage: a 4-60 minute run cannot honestly compute one, so ' +
        'this reports a state, an elapsed time and counts of what each member is doing. `paused` ' +
        'and `retrying` are not endings — they resume on their own and are not re-charged. ' +
        '`awaitingAnswer` and `stalled` will NOT move on their own.',
      annotations: { title: 'Check a run', readOnlyHint: true, openWorldHint: false },
      parameters: runIdParams,
      execute: async (raw): Promise<string> => {
        const run = await getRun(client, runIdParams.parse(raw).runId);
        if (isRunsFailure(run)) return run.message;
        return renderRun(run, now(), client);
      },
    },

    {
      name: 'list_research_runs',
      description:
        'Recent research runs on this fleet, newest first, with the state and elapsed time of each. ' +
        'Use it to find a run handle you have lost, or to see what is already in flight before ' +
        'starting another one. Elapsed times are computed against the server clock this call ' +
        'returns, not against your own.',
      annotations: { title: 'List runs', readOnlyHint: true, openWorldHint: false },
      parameters: listRunsParams,
      execute: async (raw): Promise<string> => {
        const result = await listRuns(client, listRunsParams.parse(raw).limit);
        if (isRunsFailure(result)) return result.message;
        if (result.runs.length === 0) return 'No research runs on this fleet yet.';
        return result.runs.map((run) => renderRun(run, result.now, client)).join('\n\n---\n\n');
      },
    },

    {
      name: 'list_reports',
      description:
        'Every report this device has published, newest first: the AI-generated title, its ' +
        'one-line summary, and the public URL anyone can read it at with no account. A withdrawn or ' +
        'expired report stays in the list and is marked as such rather than disappearing.',
      annotations: { title: 'List reports', readOnlyHint: true, openWorldHint: false },
      parameters: NO_ARGS,
      execute: async (): Promise<string> => {
        const reports = await listReports(client);
        if (isReportsFailure(reports)) return reports.message;
        return renderReportList(reports, new Date(now()));
      },
    },

    {
      name: 'get_report',
      description:
        'One report in full: its public URL, what it found, how many independent domains support ' +
        'it, and EACH of its files individually — the source markdown, the distilled markdown and ' +
        'the rendered HTML — as separate entries with their own download URLs. The two markdown ' +
        'files can be read straight into your context with `read_report_file`; the HTML is a link ' +
        'only, because it is untrusted client-generated markup and can be megabytes.',
      annotations: { title: 'Read a report and its files', readOnlyHint: true, openWorldHint: false },
      parameters: reportParams,
      execute: async (raw): Promise<string> => {
        const report = await getReport(client, reportParams.parse(raw).reportId);
        if (isReportsFailure(report)) return report.message;
        return renderReport(report, client, new Date(now()));
      },
    },

    {
      name: 'read_report_file',
      description:
        "Read one of a report's markdown files into your context — `source` (everything the run " +
        'gathered) or `distilled` (the written report). Returns text under a character ceiling and ' +
        'says explicitly when it truncated and by how much, because a caller that does not know it ' +
        'was cut will reason about a report it has only the beginning of. A full report is around ' +
        '300 KB, so prefer the distilled file and raise `maxChars` deliberately. Works on any ' +
        "published report id, not only this device's own — a published report is public.",
      annotations: { title: 'Read a report file', readOnlyHint: true, openWorldHint: false },
      parameters: readFileParams,
      execute: async (raw): Promise<string> => {
        const args = readFileParams.parse(raw);
        const result = await readReportFile(client, args.reportId, args.file, args.maxChars);
        if (isReportsFailure(result)) return result.message;
        return [
          `**${result.filename}** — ${result.totalChars} characters${result.truncated ? ', truncated' : ''}`,
          ...(result.truncationNote === null ? [] : [result.truncationNote]),
          `Whole file: ${result.downloadUrl}`,
          '',
          '---',
          '',
          result.text,
        ].join('\n');
      },
    },

    {
      name: 'list_devices',
      description:
        'The fleet: every machine paired to this account, whether it is awake, how many provider ' +
        'keys and signed-in runners it holds, and how many runs it is executing — plus whether cloud ' +
        'execution is available. A machine that is not answering is listed and marked, never ' +
        'omitted, because a fleet that silently drops a machine reads as a broken product. Use a ' +
        "device's id as `targetId` when creating a run.",
      annotations: { title: 'List the fleet', readOnlyHint: true, openWorldHint: false },
      parameters: NO_ARGS,
      execute: async (): Promise<string> => {
        const fleet = await getFleet(client);
        if (isControlFailure(fleet)) return fleet.message;
        return renderFleet(fleet);
      },
    },

    {
      name: 'get_budgets',
      description:
        'Every provider key and its own budget: what has been spent this period, what remains, the ' +
        'limit, and when it resets. Budgets are PER KEY, not one global cap — four keys is four ' +
        'independent budgets — and a key at its ceiling refuses runs that would use it until the ' +
        'period rolls over. Key material is never returned; a key that is set shows as a masked ' +
        'string only.',
      annotations: { title: 'Budgets and spend', readOnlyHint: true, openWorldHint: false },
      parameters: NO_ARGS,
      execute: async (): Promise<string> => {
        const budgets = await getBudgets(client);
        if (isControlFailure(budgets)) return budgets.message;
        return renderBudgets(budgets);
      },
    },

    {
      name: 'app_doctor',
      description:
        'What this server is pointed at, and what that deployment actually answers. Reports the ' +
        'configured origins, whether the device credential resolves, and which groups of tools this ' +
        'deployment can serve right now — so a tool that is unavailable reads as a fact about the ' +
        'deployment rather than as a mistake you made. Free, read-only, and it never prints the ' +
        'credential.',
      annotations: {
        title: 'What is this server pointed at?',
        readOnlyHint: true,
        openWorldHint: false,
      },
      parameters: NO_ARGS,
      execute: async (): Promise<string> => {
        const described = describeConfig(config);
        const lines: string[] = [
          '**Configuration**',
          '',
          `- App origin (reports): ${described.cloudUrl}`,
          `- API origin (fleet, budgets, runs): ${described.apiUrl}` +
            (described.apiIsSeparateOrigin ? '' : ' — the same origin as the app'),
          `- Device credential: ${described.credentialConfigured ? 'configured' : 'MISSING'}`,
          `- Request timeout: ${described.timeoutMs}ms`,
          ...described.warnings.map((warning) => `- ⚠ ${warning}`),
          '',
          '**What this deployment answers**',
          '',
        ];

        // Probed, not assumed. "Pointing the server at a self-hosted URL works"
        // is the acceptance criterion, and a wrong origin is the failure it
        // produces — so this asks rather than reporting the configuration back.
        const fleet = await getFleet(client);
        lines.push(
          isControlFailure(fleet)
            ? `- ✕ Fleet and dispatch — ${fleet.message}`
            : `- ✓ Fleet and dispatch — ${fleet.devices.length} device(s) paired`,
        );

        const budgets = await getBudgets(client);
        lines.push(
          isControlFailure(budgets)
            ? `- ✕ Budgets — ${budgets.message}`
            : `- ✓ Budgets — ${budgets.rows.length} provider row(s)`,
        );

        const reports = await listReports(client);
        lines.push(
          isReportsFailure(reports)
            ? `- ✕ Reports and report files — ${reports.message}`
            : `- ✓ Reports and report files — ${reports.length} published by this device`,
        );

        const runs = await listRuns(client, 1);
        lines.push(
          isRunsFailure(runs)
            ? `- ✕ Research runs — ${runs.message}`
            : '- ✓ Research runs — `create_research` and `get_research_status` are available',
        );

        return lines.join('\n');
      },
    },
  ];
}

/**
 * Turn a thrown argument-validation error into the sentence it should have been.
 *
 * A malformed report id or run id is the caller's mistake and the fix is in the
 * message. Letting it surface as a stack trace makes an agent retry the same
 * malformed value (spec D10).
 */
export function messageForThrown(error: unknown): string | null {
  if (error instanceof BadSlugError || error instanceof UnsafeSegmentError) return error.message;
  if (error instanceof z.ZodError) {
    return `Those arguments are not valid: ${error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'} — ${issue.message}`)
      .join('; ')}`;
  }
  return null;
}
