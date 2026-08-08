/**
 * The run seam.
 *
 * **`DOS-run-lifecycle` owns the server side of everything in this file.** It
 * was in flight in a sibling worktree while this was written and no run
 * endpoint existed in merged code, so the shapes below are this client's
 * declaration of what it speaks — named in one place precisely so that
 * reconciling them is a single file's work rather than a search (spec D6, DC-2).
 *
 * Two properties make that survivable rather than reckless:
 *
 * 1. **Parsing requires only what the tools read** and ignores everything else,
 *    so a server that answers with more fields than this knows about still
 *    works. The mechanism is Zod's default object behaviour, which STRIPS
 *    unknown keys rather than rejecting or forwarding them — so forward
 *    compatibility costs nothing and no unvalidated value survives into a tool
 *    result. `.passthrough()` would have bought the first at the price of the
 *    second, which CP §1 rightly calls "never validation".
 *
 * 2. **An absent endpoint is a stated condition.** A 404 here means this
 *    deployment does not serve runs yet, and every other tool in the server —
 *    fleet, budgets, reports, the MD files, all of them against merged and
 *    working endpoints — is unaffected.
 *
 * The refusal shapes deliberately reuse `@dossier/contract`. A budget refusal
 * IS `spendRefusalSchema`; there is no second budget model here and no way to
 * write one without the compiler noticing.
 */

import { z } from 'zod';
import {
  CLOUD_TARGET_ID,
  costBandSchema,
  spendRefusalSchema,
  type DispatchAlternative,
} from '@dossier/contract';
import type { CallResult, DossierClient } from './client.js';
import { safeSegment } from './client.js';

export const RUNS_PATH = '/v1/runs';
export const runPath = (runId: string): string => `${RUNS_PATH}/${safeSegment(runId)}`;

/**
 * Taken from `design/mocks/html/dossier-macos-mock.html`, not invented.
 *
 * The mock draws `running` (§ Run in flight), `stalled` and `cancelled`
 * (§ Run failed, § Reports), `paused` (§ Offline — "Paused, not failed …
 * nothing is re-charged"), `failed`, and completed runs in the reports list.
 *
 * `queued` is the one state with no mock of its own, and it is required rather
 * than speculative: the brief's first acceptance criterion is that
 * `create_research` "returns a handle immediately and never blocks for the run",
 * which means a handle exists before any runner has picked the work up.
 */
export const RUN_STATES = [
  'queued',
  'running',
  'stalled',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const;
export const runStateSchema = z.enum(RUN_STATES);
export type RunState = z.infer<typeof runStateSchema>;

/** States in which nothing more will happen without someone starting a new run. */
const TERMINAL: ReadonlySet<RunState> = new Set<RunState>([
  'completed',
  'failed',
  'cancelled',
]);

export function isTerminal(state: RunState): boolean {
  return TERMINAL.has(state);
}

/**
 * One run, as this client reads it.
 *
 * Every field but `runId` and `state` is optional. That is the tolerance
 * described above: a deployment that carries a title, a target and an estimate
 * gets richer output, and one that carries only the two required fields still
 * answers every tool.
 *
 * Note what is NOT here: a report URL. A completed run carries a report *slug*,
 * and this server builds the URL from its own configured origin (spec D8). A
 * URL taken from a response body would be a URL this process could be made to
 * fetch by whoever wrote that row.
 */
export const runSchema = z
  .object({
    runId: z.string().min(1).max(64),
    state: runStateSchema,
    /** The AI-generated title, once there is one (APPS-00 § The ledger is legible). */
    title: z.string().max(300).nullish(),
    question: z.string().max(20_000).nullish(),
    /** Device id or the literal `cloud`. */
    targetId: z.string().max(64).nullish(),
    targetName: z.string().max(120).nullish(),
    startedAt: z.number().int().nullish(),
    finishedAt: z.number().int().nullish(),
    /** Never hardened into a quote (DESIGN.md §7). */
    estimate: costBandSchema.nullish(),
    /** Present once a report has been published for this run. */
    reportSlug: z.string().max(64).nullish(),
    /** The stated sentence for a stalled, failed, paused or cancelled run. */
    detail: z.string().max(600).nullish(),
  });
export type Run = z.infer<typeof runSchema>;

/**
 * The alternatives a dispatch refusal offers.
 *
 * `packages/contract` owns this vocabulary as a TYPE (`DispatchAlternative`)
 * and does not export a Zod schema for it, because `apps/api` produces it and
 * never parses it. A client validating an untrusted response needs a runtime
 * schema, so this is one — and `alternativesMatchTheContract` below is a
 * compile-time assertion that it did not drift from the type it mirrors. That
 * is CP §6.10's remedy applied where a shared package cannot reach.
 */
const dispatchAlternativeSchema = z.object({
  kind: z.enum(['device', 'cloud']),
  id: z.string().max(64),
  name: z.string().max(120),
  available: z.boolean(),
  detail: z.string().max(300),
});

type MirroredAlternative = z.infer<typeof dispatchAlternativeSchema>;
/** Fails to compile if `DispatchAlternative` gains, loses or renames a field. */
export const alternativesMatchTheContract = (a: DispatchAlternative): MirroredAlternative => a;

export const CREATE_REFUSAL_REASONS = ['budget', 'dispatch', 'no-runner', 'other'] as const;
export type CreateRefusalReason = (typeof CREATE_REFUSAL_REASONS)[number];

/**
 * A refusal is a successful call carrying a decision, exactly as
 * `POST /v1/budgets/commit` and `POST /v1/dispatch/preflight` already answer
 * (spec D10). `charged` is a literal false: the whole point of refusing before
 * spend is that there is nothing to refund.
 */
export const createRefusalSchema = z
  .object({
    ok: z.literal(false),
    reason: z.enum(CREATE_REFUSAL_REASONS),
    message: z.string().max(300),
    charged: z.literal(false),
    /** Every offending provider, never only the first (contract `decideSpend`). */
    refusals: z.array(spendRefusalSchema).max(16).nullish(),
    alternatives: z.array(dispatchAlternativeSchema).max(64).nullish(),
  });
export type CreateRefusal = z.infer<typeof createRefusalSchema>;

export const createSuccessSchema = z.object({ ok: z.literal(true), run: runSchema });

export const createResponseSchema = z.union([createSuccessSchema, createRefusalSchema]);
export type CreateResponse = z.infer<typeof createResponseSchema>;

export const runResponseSchema = z.object({ run: runSchema });
export const runListResponseSchema = z.object({ runs: z.array(runSchema).max(200) });

// ── the calls ────────────────────────────────────────────────────────────────

export type RunsUnavailable = {
  ok: false;
  kind: 'runs-unavailable';
  message: string;
};

export type RunsFailure = RunsUnavailable | { ok: false; kind: 'failed'; message: string };

/**
 * The sentence an agent gets when the deployment has no run endpoint.
 *
 * It names the item that builds it, because an agent driving this product
 * against a half-built deployment needs to know the difference between "you did
 * it wrong" and "this is not here yet". A generic 404 conveys neither.
 */
export const RUNS_UNAVAILABLE_MESSAGE =
  'This Dossier deployment does not expose research runs yet — the run endpoints are built by ' +
  'DOS-run-lifecycle and are not present at the configured API URL. Everything else this server ' +
  'offers (reports, the report files, budgets and the fleet) works against this deployment now.';

function toFailure(result: Extract<CallResult<unknown>, { ok: false }>): RunsFailure {
  if (result.kind === 'absent') {
    return { ok: false, kind: 'runs-unavailable', message: RUNS_UNAVAILABLE_MESSAGE };
  }
  return { ok: false, kind: 'failed', message: result.message };
}

function parsed<T>(
  schema: z.ZodType<T>,
  value: unknown,
  what: string,
): { ok: true; value: T } | RunsFailure {
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    kind: 'failed',
    // Field paths only, never the value (CP §1): a run body carries a research
    // question, and a question is the user's own text.
    message:
      `The deployment answered with a ${what} this server could not read. Fields at fault: ` +
      `${result.error.issues.map((i) => i.path.join('.') || '(root)').join(', ')}.`,
  };
}

export type CreateRunInput = {
  question: string;
  /** A device id, or `cloud`. Omitted lets the deployment choose. */
  targetId?: string;
  tier?: 'fast' | 'max';
};

/**
 * Create a run and return whatever the deployment answered, immediately.
 *
 * AC1: this never polls, never waits for a state change, and never sleeps. The
 * request carries the same bounded timeout every other call does, so the tool
 * returns in seconds even when the run it started will take an hour.
 */
export async function createRun(
  client: DossierClient,
  input: CreateRunInput,
): Promise<CreateResponse | RunsFailure> {
  const body: Record<string, unknown> = { question: input.question };
  if (input.targetId !== undefined) {
    // `cloud` is a literal target id in the contract; anything else is a device
    // id and is narrowed before it goes anywhere near a URL or a query.
    body.targetId = input.targetId === CLOUD_TARGET_ID ? CLOUD_TARGET_ID : safeSegment(input.targetId);
  }
  if (input.tier !== undefined) body.tier = input.tier;

  const result = await client.json<unknown>(RUNS_PATH, { method: 'POST', body });
  if (!result.ok) return toFailure(result);
  const read = parsed(createResponseSchema, result.value, 'run-creation response');
  return read.ok ? read.value : read;
}

export async function getRun(client: DossierClient, runId: string): Promise<Run | RunsFailure> {
  const result = await client.json<unknown>(runPath(runId));
  if (!result.ok) return toFailure(result);
  const read = parsed(runResponseSchema, result.value, 'run');
  return read.ok ? read.value.run : read;
}

export async function listRuns(client: DossierClient, limit: number): Promise<Run[] | RunsFailure> {
  const result = await client.json<unknown>(`${RUNS_PATH}?limit=${Math.min(Math.max(limit, 1), 200)}`);
  if (!result.ok) return toFailure(result);
  const read = parsed(runListResponseSchema, result.value, 'run list');
  return read.ok ? read.value.runs : read;
}

export function isRunsFailure(value: unknown): value is RunsFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    ((value as { kind: unknown }).kind === 'runs-unavailable' ||
      (value as { kind: unknown }).kind === 'failed')
  );
}
