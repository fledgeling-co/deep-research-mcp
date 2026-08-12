/**
 * The run seam.
 *
 * **This file used to declare its own run vocabulary.** `DOS-app-mcp` shipped
 * while `DOS-run-lifecycle` was still building the server side, so it named a
 * shape, put it in one file, and said reconciling it would be that file's work
 * (spec D6, DC-2). `DOS-run-lifecycle` has merged and the shape it landed is not
 * the one that was guessed: `id` not `runId`, eight states not seven, `reason`
 * not `detail`, a bare `Run` on the item path rather than a `{ run }` wrapper,
 * `targetId` required rather than optional, and a refusal nested under
 * `refusal` rather than spread across the response.
 *
 * So the reconciliation is not a rename. Every run tool was broken against the
 * merged API, and one was broken in a way that lied — see `getRun` below.
 *
 * What replaces it is the rule the rest of this package already follows.
 * `control.ts` says it plainly: *"there is no local type for a device, a budget
 * row or a spend decision, and that is the point of this package living inside
 * the workspace: the compiler refuses a second definition rather than a reviewer
 * noticing one."* The run seam was the one place that rule was suspended, for a
 * reason that has expired.
 *
 * ### What is deliberately given up
 *
 * The old schema required only `{ runId, state }` and made everything else
 * optional, so a deployment answering with less still worked. That tolerance was
 * compensation for not knowing the shape. The contract's `runSchema` is the
 * shape `apps/api` produces, field for field, and this client now holds
 * deployments to it — reporting the field paths at fault when one does not.
 * Unknown fields are still stripped rather than rejected (Zod's default), so a
 * *richer* server still parses; a *poorer* one is now a stated mismatch instead
 * of a half-rendered run.
 */

import { z } from 'zod';
import {
  CLOUD_TARGET_ID,
  runListResponseSchema,
  runSchema,
  runTierSchema,
  startRunRequestSchema,
  startRunResponseSchema,
  type Run,
  type RunListResponse,
  type RunState,
  type RunTier,
  type StartRunResponse,
} from '@dossier/contract';
import type { CallResult, DossierClient } from './client.js';
import { safeSegment } from './client.js';

export const RUNS_PATH = '/v1/runs';
export const runPath = (runId: string): string => `${RUNS_PATH}/${safeSegment(runId)}`;
/** The stop route. `runPath` has already validated the segment. */
export const stopPath = (runId: string): string => `${runPath(runId)}/stop`;

export type { Run, RunListResponse, RunState, RunTier, StartRunResponse };

/**
 * What a state means for someone deciding whether to wait.
 *
 * Three answers rather than the two a `isTerminal` boolean gave, because the
 * contract's eight states genuinely divide three ways and collapsing them loses
 * the one that matters most: `awaitingAnswer` and `stalled` are not finished and
 * will not move on their own either. Telling an agent that a run awaiting a
 * clarifying answer is "still running" is how a run waits forever.
 *
 * `isLiveRunState` in the contract answers the first of these; the other two
 * have no counterpart there because no other surface needed the distinction in
 * words. The switch is exhaustive, so a ninth state cannot be added to the
 * contract without this failing to compile.
 */
export type RunDisposition = 'live' | 'waitingOnYou' | 'settled';

export function dispositionOf(state: RunState): RunDisposition {
  switch (state) {
    case 'running':
    case 'retrying':
    case 'paused':
      return 'live';
    case 'awaitingAnswer':
    case 'stalled':
      return 'waitingOnYou';
    case 'done':
    case 'failed':
    case 'cancelled':
      return 'settled';
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

export function isSettled(state: RunState): boolean {
  return dispositionOf(state) === 'settled';
}

/**
 * Will `POST /v1/runs/:id/stop` actually write to a run in this state?
 *
 * **A third predicate, because the two that already exist answer other
 * questions and disagree with each other about `stalled`.**
 *
 * `apps/api`'s `TERMINAL_RUN_STATES` — `done`, `failed`, `cancelled`, `stalled`
 * — asks *may this run still be written to*, and `RunsService.cancel` returns
 * `null` for every member of it, which the controller turns into a 404.
 * `dispositionOf` asks *should you wait for this*, and calls `stalled`
 * `waitingOnYou` rather than `settled`, because a stalled run has not finished
 * — it has stopped making progress.
 *
 * Both are right about their own question. Neither answers this one. A stop
 * that tested `isSettled` would read the 404 from stopping a stalled run as an
 * inconsistency and report a race for the most ordinary case there is.
 *
 * `TERMINAL_RUN_STATES` is not importable here — it lives in `apps/api`, which
 * this package does not depend on and must not — so the partition is declared
 * exhaustively and pinned against all eight states by a test. A ninth state
 * added to the contract fails to compile here rather than defaulting to
 * stoppable.
 */
export function isStoppable(state: RunState): boolean {
  switch (state) {
    case 'running':
    case 'retrying':
    case 'awaitingAnswer':
    case 'paused':
      return true;
    case 'done':
    case 'failed':
    case 'cancelled':
    case 'stalled':
      return false;
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

// ── the responses, as `apps/api` actually answers them ───────────────────────

/**
 * `GET /v1/runs/:id` answers a bare `Run`.
 *
 * Not `{ run }`. That wrapper was this client's guess and it is why
 * `get_research_status` reported "the deployment answered with a run this
 * server could not read" for every live run.
 */
export const runResponseSchema = runSchema;

export type RunsUnavailable = { ok: false; kind: 'runs-unavailable'; message: string };
export type RunNotFound = { ok: false; kind: 'run-not-found'; message: string };
export type RunsFailure = RunsUnavailable | RunNotFound | { ok: false; kind: 'failed'; message: string };

/**
 * The sentence an agent gets when the deployment has no run endpoints at all.
 *
 * Kept, rather than deleted now that the endpoints exist, because a self-hosted
 * deployment pinned to an older `apps/api` is a first-class case in this product
 * (APPS-00 § Commercial model). It names the item that builds them, because an
 * agent needs the difference between "you did it wrong" and "this is not here".
 */
export const RUNS_UNAVAILABLE_MESSAGE =
  'This Dossier deployment does not expose research runs — the run endpoints are built by ' +
  'DOS-run-lifecycle and are not present at the configured API URL. Everything else this server ' +
  'offers (reports, the report files, budgets and the fleet) works against this deployment now.';

export const runNotFoundMessage = (runId: string): string =>
  `No run with the id \`${runId}\` on this fleet. Run ids are scoped to the devices your ` +
  'credential is paired with, and a run started elsewhere is not visible here. ' +
  '`list_research_runs` shows the ones that are.';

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

// ── create ───────────────────────────────────────────────────────────────────

export type CreateRunInput = {
  question: string;
  /** A device id, or the literal `cloud`. Required — see `badRequestMessage`. */
  targetId: string;
  tier?: RunTier;
  skipInterview?: boolean;
};

/**
 * The outbound body is validated against the contract's own request schema.
 *
 * `StartRunDto` in `apps/api` mirrors `startRunRequestSchema`, and Nest's global
 * `ValidationPipe` runs with `forbidNonWhitelisted`. So a body this schema
 * rejects is a body the server would answer 400 to — and a 400 arrives here as
 * `rejected`, which an agent reads as "something is wrong with the deployment"
 * rather than "you left out the field named in this sentence".
 *
 * Validating outbound is unusual and it is deliberate: this is the one request
 * in the package composed from model-generated arguments.
 */
export function composeStartRequest(
  input: CreateRunInput,
): { ok: true; body: Record<string, unknown> } | { ok: false; message: string } {
  const targetId =
    input.targetId === CLOUD_TARGET_ID ? CLOUD_TARGET_ID : safeSegment(input.targetId);

  const candidate = {
    question: input.question,
    targetId,
    ...(input.tier === undefined ? {} : { tier: input.tier }),
    ...(input.skipInterview === undefined ? {} : { skipInterview: input.skipInterview }),
  };

  const result = startRunRequestSchema.safeParse(candidate);
  if (!result.success) {
    return {
      ok: false,
      message:
        'That run cannot be started as described. ' +
        result.error.issues
          .map((issue) => `${issue.path.join('.') || '(root)'} — ${issue.message}`)
          .join('; '),
    };
  }
  return { ok: true, body: result.data };
}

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
): Promise<StartRunResponse | RunsFailure> {
  const composed = composeStartRequest(input);
  if (!composed.ok) return { ok: false, kind: 'failed', message: composed.message };

  const result = await client.json<unknown>(RUNS_PATH, { method: 'POST', body: composed.body });
  if (!result.ok) return toFailure(result);
  const read = parsed(startRunResponseSchema, result.value, 'run-creation response');
  return read.ok ? read.value : read;
}

// ── read ─────────────────────────────────────────────────────────────────────

/**
 * One run, or the reason there is not one.
 *
 * ### The 404 that meant two things
 *
 * `GET /v1/runs/:id` answers 404 for an unknown run id — `NotFoundException('No
 * such run')` — and a deployment with no run endpoints answers 404 for the same
 * path. This client used to map both to `RUNS_UNAVAILABLE_MESSAGE`, so a typo'd
 * run id told the caller *"this Dossier deployment does not expose research runs
 * yet"*: the graceful-degradation sentence, delivered as a falsehood about a
 * working deployment, on the one path an agent hits most.
 *
 * Rather than guess from a body it does not control, this asks the collection.
 * `GET /v1/runs` exists exactly when the feature exists, so one extra request —
 * only ever on the error path — turns an inference into a measurement.
 */
export async function getRun(client: DossierClient, runId: string): Promise<Run | RunsFailure> {
  const result = await client.json<unknown>(runPath(runId));
  if (result.ok) {
    const read = parsed(runResponseSchema, result.value, 'run');
    return read.ok ? read.value : read;
  }
  if (result.kind !== 'absent') return toFailure(result);

  const probe = await client.json<unknown>(RUNS_PATH);
  if (!probe.ok) {
    // Only an ABSENT collection is evidence that this deployment serves no runs.
    // A collection that answered 500 says the deployment is broken, which is a
    // third condition and gets its own sentence rather than being folded into
    // either of the other two — reporting a broken deployment as "no such run"
    // sends someone to check an id that was never the problem.
    return toFailure(probe);
  }
  return { ok: false, kind: 'run-not-found', message: runNotFoundMessage(runId) };
}

/**
 * Recent runs, newest first, and the server's own clock.
 *
 * The clock matters: `RunListResponse` carries `now` precisely so a client
 * computes elapsed against the server rather than against its own machine, and
 * a stdio MCP server can be running on a laptop whose clock is minutes out.
 *
 * **`limit` is applied here, not sent.** `GET /v1/runs` takes no query
 * parameters — it is bounded server-side at `MAX_RUNS_RETURNED` — so a `?limit=`
 * would be a number this client tells the caller about and the server ignores.
 */
export async function listRuns(
  client: DossierClient,
  limit: number,
): Promise<RunListResponse | RunsFailure> {
  const result = await client.json<unknown>(RUNS_PATH);
  if (!result.ok) return toFailure(result);
  const read = parsed(runListResponseSchema, result.value, 'run list');
  if (!read.ok) return read;
  const bounded = Math.min(Math.max(Math.trunc(limit), 1), 200);
  return { runs: read.value.runs.slice(0, bounded), now: read.value.now };
}

// ── stop ─────────────────────────────────────────────────────────────────────

/**
 * What stopping a run turned out to mean.
 *
 * Three outcomes, none of which is a failure. The two that ARE failures — no
 * such run on this fleet, and a deployment with no run endpoints — come back as
 * `RunsFailure`, the channel every other run tool already returns on. No new
 * error channel is introduced for the stop, and no seventh `StartRefusal` kind:
 * that union is the vocabulary of refusing to START a run, six ways about
 * money, keys and dispatch, and none of them can describe a stop.
 */
export type StopOutcome =
  /** It was live, and it is not any more. */
  | { kind: 'stopped'; run: Run }
  /** It had already reached a state the API will not write to. Not an error. */
  | { kind: 'already-settled'; run: Run }
  /** The stop 404'd but the run reads as live. Stated, never reported as success. */
  | { kind: 'raced'; run: Run };

/**
 * Stop a run, and resolve the 404 that means three different things.
 *
 * `RunsService.cancel` returns `null` both for a run this fleet cannot see and
 * for one already in `TERMINAL_RUN_STATES`, and the controller maps `null` to
 * `NotFoundException('No such run')`. A deployment with no run endpoints answers
 * 404 for the same path. Three conditions, one status.
 *
 * Rather than guess from a body it does not control, this re-reads the run —
 * the same move `getRun` makes, and it is `getRun` that gets called, because it
 * has already separated *absent endpoint* from *absent run* by probing the
 * collection. So one follow-up call resolves all three, and it happens only on
 * the error path: an ordinary stop is a single request.
 */
export async function stopRun(
  client: DossierClient,
  runId: string,
): Promise<StopOutcome | RunsFailure> {
  const result = await client.json<unknown>(stopPath(runId), { method: 'POST' });
  if (result.ok) {
    const read = parsed(runResponseSchema, result.value, 'stopped run');
    return read.ok ? { kind: 'stopped', run: read.value } : read;
  }
  // Only a 404 is ambiguous. A 401, a 500 or a timeout says what it says.
  if (result.kind !== 'absent') return toFailure(result);

  const current = await getRun(client, runId);
  if (isRunsFailure(current)) return current;

  return isStoppable(current.state)
    ? { kind: 'raced', run: current }
    : { kind: 'already-settled', run: current };
}

const FAILURE_KINDS = new Set(['runs-unavailable', 'run-not-found', 'failed']);

export function isRunsFailure(value: unknown): value is RunsFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof (value as { kind: unknown }).kind === 'string' &&
    FAILURE_KINDS.has((value as { kind: string }).kind)
  );
}

/** Re-exported so `tools.ts` can describe the two tiers without re-typing them. */
export const TIER_VALUES = runTierSchema.options;
