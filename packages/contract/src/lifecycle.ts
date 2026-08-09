/**
 * The run lifecycle — dispatch, progress, and recovery.
 *
 * This is the vocabulary four surfaces share for what a run IS and what happens
 * to it when something goes wrong. `apps/api` decides with it, `apps/web`
 * renders with it, `apps/macos` executes with it through the Swift mirror in
 * `packages/dossier-kit`, and both suites read `lifecycle.fixtures.json` so the
 * two implementations are pinned to each other rather than each to itself
 * (CP §6.10).
 *
 * ## Why the defaults are the way round
 *
 * lifeline measured this exact failure class on this exact shape of work:
 * across 1,054 workflow runs 646 had quietly lost at least one agent, and of
 * 1,816 dead agents **every cause but one was temporary**.
 *
 * That inverts the instinct. The natural implementation treats an error it does
 * not recognise as fatal, because "unknown" feels like "bad". The measurement
 * says that answer is wrong 1,815 times out of 1,816. So permanence has to be
 * PROVEN here, and an unclassified failure retries.
 *
 * The one thing that is never assumed in the other direction is money: see
 * `decideRecovery`.
 */

import { z } from 'zod';
import { type CostBand, costBandSchema } from './device';

// ── constants the mocks state ────────────────────────────────────────────────

/**
 * `grok-cli retrying — rate limited, attempt 2 of 30`.
 *
 * Written in three mocks (macOS, iOS, web) and equal to lifeline's own cap. One
 * ceiling rather than one per runner: the ceiling exists to bound a loop, not to
 * model a vendor, and a per-runner table would be five numbers nobody measured.
 */
export const MAX_TRANSIENT_ATTEMPTS = 30;

/** `no forward progress for 15m — marked stalled` (macOS run-failed frame). */
export const STALL_WINDOW_MS = 15 * 60_000;

/** Backoff floor, ceiling, and growth. Full jitter is drawn inside the ceiling. */
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_CAP_MS = 5 * 60_000;

/**
 * How long a capacity park waits when the runner names no reset time.
 *
 * A usage cap resolves on a clock rather than on a counter, so this is a poll
 * interval and not a backoff: parking longer than the cap lasts wastes the
 * user's time, parking shorter re-asks a provider that already said no.
 */
export const DEFAULT_PARK_MS = 5 * 60_000;

/** A park never waits longer than this without re-checking, whatever a header claims. */
export const MAX_PARK_MS = 60 * 60_000;

// ── run and member state ─────────────────────────────────────────────────────

/**
 * The states a whole run can be in.
 *
 * `stalled` and `awaitingAnswer` are added by this feature: the merged
 * `StatusSnapshot.RunState` carried neither, and the brief requires stalled to
 * be *"reported as stalled, distinctly from failed and from running"*.
 */
export const RUN_STATES = [
  'running',
  'retrying',
  'awaitingAnswer',
  'paused',
  'stalled',
  'done',
  'failed',
  'cancelled',
] as const;
export const runStateSchema = z.enum(RUN_STATES);
export type RunState = z.infer<typeof runStateSchema>;

/** A run is live when it may still make progress without a person doing anything. */
export function isLiveRunState(state: RunState): boolean {
  return state === 'running' || state === 'retrying' || state === 'paused';
}

/**
 * States a single panel member can be in.
 *
 * The mocks draw member counts (`2 running · 2 done · 1 retrying`) beside one
 * run state, so the two levels are genuinely different things and are modelled
 * separately rather than one being derived by counting the other.
 */
export const MEMBER_STATES = ['pending', 'running', 'retrying', 'parked', 'done', 'failed'] as const;
export const memberStateSchema = z.enum(MEMBER_STATES);
export type MemberState = z.infer<typeof memberStateSchema>;

/** Terminal means "will not change on its own". Everything else is still owed an answer. */
export function isTerminalMemberState(state: MemberState): boolean {
  return state === 'done' || state === 'failed';
}

// ── failure classification ───────────────────────────────────────────────────

export const FAILURE_CLASSES = ['transient', 'capacity', 'offline', 'permanent'] as const;
export const failureClassSchema = z.enum(FAILURE_CLASSES);
export type FailureClass = z.infer<typeof failureClassSchema>;

/**
 * Where an attempt was when it died, which decides whether recovery would
 * RE-DISPATCH or merely RE-POLL.
 *
 * This distinction is the one that keeps the money rule honest. "Never retry a
 * paid run" is too blunt: a 4–60 minute research job runs provider-side and
 * survives our disconnect, so reconnecting to watch it again costs nothing.
 * What costs money is handing the job over a second time.
 */
export const ATTEMPT_PHASES = ['dispatching', 'awaiting'] as const;
export const attemptPhaseSchema = z.enum(ATTEMPT_PHASES);
export type AttemptPhase = z.infer<typeof attemptPhaseSchema>;

/**
 * Patterns are ordered, and the order is load-bearing.
 *
 * `offline` is tested before `capacity` and `capacity` before `permanent`,
 * because the words overlap: a 429 body routinely contains "unauthorized" from
 * an upstream proxy, and matching `permanent` first would turn a rate limit —
 * the single most common temporary cause — into a dead run.
 */
const OFFLINE_PATTERNS: readonly RegExp[] = [
  /\bENOTFOUND\b/i,
  /\bEAI_AGAIN\b/i,
  /\bENETUNREACH\b/i,
  /\bENETDOWN\b/i,
  /\bEHOSTUNREACH\b/i,
  /no route to host/i,
  /network is (unreachable|down)/i,
  /getaddrinfo/i,
  /dns (lookup )?fail/i,
  /(you (are|appear) )?offline/i,
  /no internet connection/i,
];

const CAPACITY_PATTERNS: readonly RegExp[] = [
  /rate.?limit/i,
  /too many requests/i,
  /\bquota\b/i,
  /usage limit/i,
  /\boverloaded\b/i,
  /capacity/i,
  /try again (later|in \d)/i,
  /resets? (at|in)\b/i,
  /insufficient_quota/i,
];

const PERMANENT_PATTERNS: readonly RegExp[] = [
  /unknown (option|argument|flag|command)/i,
  /unrecognized (option|argument)/i,
  /invalid (api[ _-]?)?key/i,
  /\bunauthori[sz]ed\b/i,
  /authentication (failed|required)/i,
  /not (signed|logged) in/i,
  /model .{0,40}not found/i,
  /no such (model|command|file)/i,
  /permission denied/i,
  /^usage:/im,
  /refused to (answer|respond|continue)/i,
  /invalid[_ ]request/i,
];

/**
 * An HTTP status is the most reliable signal there is, so it is read first and
 * nothing below can override it.
 */
function classFromStatus(status: number): FailureClass | null {
  if (status === 429) return 'capacity';
  // Anthropic's 529 and the general "server is full" family.
  if (status === 529 || status === 503) return 'capacity';
  if (status >= 500) return 'transient';
  if (status === 401 || status === 403 || status === 404 || status === 400 || status === 422) {
    return 'permanent';
  }
  return null;
}

export type FailureEvidence = {
  /** Process exit code, when the runner was a subprocess. */
  exitCode?: number | null;
  /** Signal name, when the process was killed. */
  signal?: string | null;
  /** Whatever the runner said. Matched case-insensitively. */
  stderr?: string | null;
  /** HTTP status, when the failure came from an API rather than a process. */
  httpStatus?: number | null;
};

/**
 * What kind of failure this was.
 *
 * Returns `transient` when nothing matches — deliberately, and it is the whole
 * argument of this module. See the file header.
 */
export function classifyFailure(evidence: FailureEvidence): FailureClass {
  const status = evidence.httpStatus ?? null;
  if (status !== null) {
    const fromStatus = classFromStatus(status);
    if (fromStatus !== null) return fromStatus;
  }

  const text = evidence.stderr ?? '';
  if (text.length > 0) {
    if (OFFLINE_PATTERNS.some((p) => p.test(text))) return 'offline';
    if (CAPACITY_PATTERNS.some((p) => p.test(text))) return 'capacity';
    if (PERMANENT_PATTERNS.some((p) => p.test(text))) return 'permanent';
  }

  // A killed process is a temporary condition — an OOM kill, a laptop lid, a
  // parent going away. It is never evidence that the job itself is impossible.
  if (evidence.signal !== null && evidence.signal !== undefined && evidence.signal !== '') {
    return 'transient';
  }

  return 'transient';
}

// ── backoff ──────────────────────────────────────────────────────────────────

/**
 * The ceiling for attempt `n`, before jitter: `min(cap, base * 2^(n-1))`.
 *
 * `attempt` is 1-based — the delay before the SECOND try is `attemptCeilingMs(1)`.
 */
export function backoffCeilingMs(attempt: number): number {
  if (attempt < 1) return BACKOFF_BASE_MS;
  // 2^30 * 2000 overflows nothing in doubles, but clamp the exponent anyway so a
  // corrupt attempt counter cannot produce Infinity and then NaN downstream.
  const exponent = Math.min(attempt - 1, 40);
  return Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** exponent);
}

/**
 * Full jitter — a uniform draw in `[0, ceiling]` rather than `ceiling ± a bit`.
 *
 * Equal-jitter and no-jitter schedules re-synchronise every client that failed
 * at the same moment, which is how a provider that rate-limited five members at
 * once gets all five back simultaneously and rate-limits them again. The draw is
 * injected so the schedule is deterministic in both test suites.
 */
export function backoffDelayMs(attempt: number, jitter: (ceilingMs: number) => number): number {
  const ceiling = backoffCeilingMs(attempt);
  const drawn = jitter(ceiling);
  if (!Number.isFinite(drawn)) return ceiling;
  return Math.max(0, Math.min(ceiling, Math.floor(drawn)));
}

// ── the recovery decision ────────────────────────────────────────────────────

export type RecoveryAction =
  | { action: 'retry'; failure: FailureClass; attempt: number; delayMs: number }
  | { action: 'park'; failure: 'capacity'; resumeAt: number }
  | { action: 'pause'; failure: 'offline' }
  | { action: 'fail'; failure: FailureClass; reason: string };

export type RecoveryInput = {
  failure: FailureClass;
  phase: AttemptPhase;
  /**
   * True once the provider has accepted this job and the estimate is on the
   * ledger. Committed money is not refunded — the mock says so in its own words.
   */
  spendCommitted: boolean;
  /** Transient attempts already consumed, including the one that just failed. */
  transientAttemptsUsed: number;
  /** A `Retry-After` the runner supplied, in millis. Null when it named none. */
  retryAfterMs?: number | null;
  now: number;
  jitter: (ceilingMs: number) => number;
};

/**
 * What to do about a failed attempt.
 *
 * ### The money rule, and why it is a branch that does not exist
 *
 * The brief's second open question: *"whether a paid run that dies after the
 * provider accepted it is ever retried automatically."* The macOS run-failed
 * mock answers it — *"The provider accepted the job, so the estimate committed
 * to the ledger stands. Retrying starts a new run and a new charge."*
 *
 * The naive reading of that is "never retry a paid run", and it is wrong in an
 * expensive direction of its own: a deep-research job runs provider-side for
 * 4–60 minutes and outlives our connection, so reconnecting to WATCH it again
 * costs nothing, and refusing to reconnect would abandon a report the user has
 * already paid for. Losing a paid report is as bad as buying two.
 *
 * So the discriminator is not "was money spent" but **"would recovery hand the
 * job over a second time"**:
 *
 * - `awaiting` — the provider has it. Recovery re-polls. Always free.
 * - `dispatching` — we do not know whether it landed. Recovery re-dispatches.
 *   With spend committed, that buys a second report, and it is refused here.
 *
 * That refusal is checked before the class switch, so no future cause class can
 * route around it.
 *
 * ### Which failures cost an attempt
 *
 * Only `transient`. `offline` and `capacity` are bounded by a clock rather than
 * by a counter, and burning a 30-attempt budget on a rate limit is how a run
 * that would have finished dies at attempt 30 — the exact shape lifeline
 * measured. The mock is explicit that the internet dropping *"costs you
 * nothing"*.
 */
export function decideRecovery(input: RecoveryInput): RecoveryAction {
  const { failure, phase, spendCommitted, transientAttemptsUsed, now, jitter } = input;

  if (failure === 'permanent') {
    return {
      action: 'fail',
      failure,
      reason: 'The runner refused this job rather than failing at it. Retrying would refuse again.',
    };
  }

  // Offline pauses whatever the phase: pausing re-charges nothing and consumes
  // no attempt, and both phases resume correctly on reconnect.
  if (failure === 'offline') {
    return { action: 'pause', failure: 'offline' };
  }

  if (failure === 'capacity') {
    const named = input.retryAfterMs ?? null;
    const wait =
      named !== null && Number.isFinite(named) && named > 0
        ? Math.min(named, MAX_PARK_MS)
        : DEFAULT_PARK_MS;
    return { action: 'park', failure: 'capacity', resumeAt: now + wait };
  }

  // ── transient ──
  // The money rule. Before the attempt budget, because "we have already paid for
  // this" outranks "we have attempts left".
  if (phase === 'dispatching' && spendCommitted) {
    return {
      action: 'fail',
      failure,
      reason:
        'The provider accepted this job, so the estimate committed to the ledger stands. ' +
        'Retrying would start a new run and a new charge.',
    };
  }

  if (transientAttemptsUsed >= MAX_TRANSIENT_ATTEMPTS) {
    return {
      action: 'fail',
      failure,
      reason: `Stopped after ${MAX_TRANSIENT_ATTEMPTS} attempts. Every one failed for a reason that usually clears on its own, which is worth saying rather than hiding.`,
    };
  }

  const attempt = Math.max(1, transientAttemptsUsed);
  return {
    action: 'retry',
    failure,
    attempt: attempt + 1,
    delayMs: backoffDelayMs(attempt, jitter),
  };
}

// ── the settle decision ──────────────────────────────────────────────────────

export type RunMemberView = {
  id: string;
  /** `gemini`, `claude-cli` — the mono label the terminal block prints. */
  label: string;
  state: MemberState;
  /** Set when `state` is `failed`. */
  failure?: FailureClass | null;
};

export type RunCircumstances = {
  members: RunMemberView[];
  cancelledAt: number | null;
  /** The interview is open and nothing has spent. */
  awaitingAnswer: boolean;
  /** No network. Pauses rather than fails. */
  offline: boolean;
  /** When the journal last recorded forward progress. */
  lastProgressAt: number;
  now: number;
};

export type RunStateDecision = {
  state: RunState;
  /** Members with no terminal outcome. A non-empty list is what forbids `done`. */
  unsettled: string[];
  /** Members that failed. Carried even on `done`, so nothing is silently dropped. */
  failed: string[];
  /**
   * Why this run is not `done`, when it settled some other way. A stated
   * sentence, never a bare code — the surfaces render it directly.
   */
  reason: string | null;
};

/**
 * The state a run is in, given its members and its circumstances.
 *
 * ### The invariant this function exists to hold
 *
 * > **A run settles as `done` only when every dispatched member reached a
 * > terminal outcome.**
 *
 * There is no branch below that returns `done` with a non-empty `unsettled`,
 * and the fixture table asserts it across every case. This is the type-level
 * form of the defect the brief names — *"a run reporting 'completed' having
 * lost work"* — and lifeline's 646-of-1,054 number is what it looks like when
 * this rule is a convention rather than a function.
 *
 * A run that has lost a member settles `stalled`, which is a state a person can
 * act on, rather than `done`, which tells them there is nothing to act on.
 *
 * ### Why a `done` run may still carry failures
 *
 * A five-member panel where one member permanently failed and four produced
 * findings HAS a report, and calling that run `failed` would throw the work
 * away. The failure is not lost either: it is listed in `failed` and every
 * surface renders it. Recorded failure is not lost work; an unaccounted member
 * is, and that is the one this refuses to call done.
 */
export function decideRunState(circumstances: RunCircumstances): RunStateDecision {
  const { members, cancelledAt, awaitingAnswer, offline, lastProgressAt, now } = circumstances;

  const unsettled = members.filter((m) => !isTerminalMemberState(m.state)).map((m) => m.id);
  const failed = members.filter((m) => m.state === 'failed').map((m) => m.id);
  const done = members.filter((m) => m.state === 'done');

  // A person stopping a run outranks everything, including a member that is
  // still winding down: they asked, and the answer is not "still running".
  if (cancelledAt !== null) {
    return { state: 'cancelled', unsettled, failed, reason: 'Stopped.' };
  }

  if (unsettled.length === 0) {
    if (members.length === 0) {
      return {
        state: 'failed',
        unsettled,
        failed,
        reason: 'Nothing was dispatched, so there is nothing to report.',
      };
    }
    if (done.length === 0) {
      return {
        state: 'failed',
        unsettled,
        failed,
        reason: 'Every member failed, so there is no report to merge.',
      };
    }
    // Every member accounted for and at least one produced something.
    return { state: 'done', unsettled, failed, reason: null };
  }

  // ── still owed an answer by at least one member ──

  if (awaitingAnswer) {
    return {
      state: 'awaitingAnswer',
      unsettled,
      failed,
      reason: 'Waiting on an answer. Nothing has spent yet.',
    };
  }

  if (offline) {
    return {
      state: 'paused',
      unsettled,
      failed,
      reason: 'Paused — offline. It resumes on its own when the connection returns.',
    };
  }

  const waiting = members.filter((m) => m.state === 'retrying' || m.state === 'parked');
  const working = members.filter((m) => m.state === 'running' || m.state === 'pending');

  // Stall detection deliberately excludes a run whose members are all retrying
  // or parked. A parked member has a known resume time, so silence from it is
  // expected rather than evidence of death — and marking every rate-limited run
  // stalled after fifteen minutes is precisely the "temporary cause treated as
  // fatal" error this whole module is written against.
  if (working.length > 0 && now - lastProgressAt > STALL_WINDOW_MS) {
    return {
      state: 'stalled',
      unsettled,
      failed,
      reason: `No forward progress for ${Math.floor(STALL_WINDOW_MS / 60_000)}m — marked stalled. ${unsettled.length} member${unsettled.length === 1 ? '' : 's'} never reported.`,
    };
  }

  if (working.length === 0 && waiting.length > 0) {
    return { state: 'retrying', unsettled, failed, reason: null };
  }

  return { state: 'running', unsettled, failed, reason: null };
}

// ── progress, which has no percentage ────────────────────────────────────────

/**
 * What a live run can honestly report.
 *
 * **There is no percentage field and no method that returns one**, and that
 * absence is the design rule made structural — the same technique as
 * `MeterStyle` having no red case. DESIGN.md §5: *"not a progress percentage the
 * system cannot honestly compute. A 4–60 minute job that fakes a percentage is
 * lying."* A type that cannot express the violation is cheaper than a review
 * that has to keep catching it.
 */
export type RunProgress = {
  elapsedMs: number;
  running: number;
  done: number;
  retrying: number;
};

export function progressOf(input: {
  members: RunMemberView[];
  startedAt: number;
  now: number;
}): RunProgress {
  const { members, startedAt, now } = input;
  return {
    elapsedMs: Math.max(0, now - startedAt),
    running: members.filter((m) => m.state === 'running' || m.state === 'pending').length,
    done: members.filter((m) => m.state === 'done').length,
    // A parked member is drawn as retrying: the mock's chip row says
    // `1 retrying` for a member that was rate limited, and to the person reading
    // it "waiting to try again" is one idea, not two.
    retrying: members.filter((m) => m.state === 'retrying' || m.state === 'parked').length,
  };
}

/**
 * The two elapsed forms the mocks use, and they are not interchangeable.
 *
 *   `clock` — `12:04`, the big mono number on the run card and the Live Activity
 *   `words` — `12m 04s`, the popover's inline `12m 04s elapsed`
 */
export type ElapsedForm = 'clock' | 'words';

export function formatElapsed(millis: number, form: ElapsedForm = 'clock'): string {
  const total = Math.max(0, Math.floor(millis / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');

  if (form === 'clock') {
    return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
  }
  if (hours > 0) return `${hours}h ${pad(minutes)}m`;
  if (minutes > 0) return `${minutes}m ${pad(seconds)}s`;
  return `${seconds}s`;
}

// ── clarifying questions ─────────────────────────────────────────────────────

/**
 * A question the interview asks before anything spends.
 *
 * `field` names the engine input the answer becomes — the macOS mock prints
 * *"This becomes `decisionContext` — the single field that most changes what
 * comes back"* — so the surfaces can show what a given answer buys.
 */
export const clarifyingQuestionSchema = z.object({
  id: z.string().max(64),
  runId: z.string().max(64),
  /** 1-based. The mocks render `Question 2 of 4`. */
  ordinal: z.number().int().min(1).max(50),
  total: z.number().int().min(1).max(50),
  prompt: z.string().max(500),
  helpText: z.string().max(500).nullable(),
  field: z.string().max(60).nullable(),
  askedAt: z.number().int(),
  answeredAt: z.number().int().nullable(),
  /** Which device answered. Attribution, not authorisation. */
  answeredByDeviceId: z.string().max(64).nullable(),
  answer: z.string().max(4000).nullable(),
});
export type ClarifyingQuestion = z.infer<typeof clarifyingQuestionSchema>;

/** `Question 2 of 4` — the nav subtitle on both the Mac and the phone. */
export function formatQuestionPosition(question: Pick<ClarifyingQuestion, 'ordinal' | 'total'>): string {
  return `Question ${question.ordinal} of ${question.total}`;
}

export type QuestionDelivery = {
  deviceId: string;
  deviceName: string;
  /** True for the device that started the run. */
  isOrigin: boolean;
};

/**
 * Where a question goes.
 *
 * The brief: *"clarifying questions routed back to whoever started it"*. The
 * origin device leads, and the mock shows the rest as a stated line —
 * *"Also sent to · iPhone (Luke) · answered there, it continues here"* — so a
 * user who walked away from the Mac is not the reason a run waits forever.
 *
 * Unreachable devices are filtered out of DELIVERY rather than dimmed, which is
 * the one place this feature departs from "dimmed, never hidden": that rule is
 * about a fleet LIST, where an absent row reads as a lost machine. A push to a
 * machine that is not answering is not a row, it is a message into a void.
 * The origin device is kept even when unreachable, so the delivery record still
 * says who was asked.
 */
export function routeQuestion(input: {
  originDeviceId: string;
  devices: { id: string; name: string; reachable: boolean }[];
}): QuestionDelivery[] {
  const { originDeviceId, devices } = input;
  const origin = devices.find((d) => d.id === originDeviceId) ?? null;

  const others = devices
    .filter((d) => d.id !== originDeviceId && d.reachable)
    .map((d) => ({ deviceId: d.id, deviceName: d.name, isOrigin: false }));

  if (origin === null) return others;
  return [{ deviceId: origin.id, deviceName: origin.name, isOrigin: true }, ...others];
}

/** `Also sent to · iPhone (Luke) · answered there, it continues here` */
export function formatAlsoSentTo(deliveries: QuestionDelivery[]): string | null {
  const others = deliveries.filter((d) => !d.isOrigin);
  if (others.length === 0) return null;
  const names = others.map((d) => d.deviceName).join(' · ');
  return `Also sent to · ${names} · answered there, it continues here`;
}

// ── wire shapes ──────────────────────────────────────────────────────────────

export const RUN_TIERS = ['fast', 'max'] as const;
export const runTierSchema = z.enum(RUN_TIERS);
export type RunTier = z.infer<typeof runTierSchema>;

/**
 * `fast — 4–20 min` / `max — 10–60 min`, the web composer's own select options.
 */
export function formatTier(tier: RunTier): string {
  return tier === 'fast' ? 'fast — 4–20 min' : 'max — 10–60 min';
}

export const startRunRequestSchema = z
  .object({
    question: z.string().trim().min(1, 'A run needs a question').max(20_000),
    /** A device id, or the literal `cloud`. Validated by `decideDispatch`. */
    targetId: z.string().max(64),
    tier: runTierSchema.default('fast'),
    /** Skip the interview and run with what was typed. */
    skipInterview: z.boolean().default(false),
  })
  .strict();
export type StartRunRequest = z.infer<typeof startRunRequestSchema>;

export const runMemberSchema = z.object({
  id: z.string().max(64),
  label: z.string().max(60),
  state: memberStateSchema,
  failure: failureClassSchema.nullable(),
  /** Transient attempts consumed. Renders as `attempt 2 of 30`. */
  attempt: z.number().int().min(0).max(MAX_TRANSIENT_ATTEMPTS),
  /** When a parked member will be re-checked. */
  resumeAt: z.number().int().nullable(),
  /** The mono detail the terminal block prints: `18 findings · 14 domains`. */
  detail: z.string().max(200),
});
export type RunMember = z.infer<typeof runMemberSchema>;

export const runSchema = z.object({
  id: z.string().max(64),
  /** The AI-generated title. A run carries a human label from the moment it costs. */
  title: z.string().max(200),
  summary: z.string().max(400).nullable(),
  question: z.string().max(20_000),
  state: runStateSchema,
  tier: runTierSchema,
  targetId: z.string().max(64),
  targetName: z.string().max(60),
  /** Who started it, and therefore who a question goes back to. */
  originDeviceId: z.string().max(64),
  startedAt: z.number().int(),
  finishedAt: z.number().int().nullable(),
  lastProgressAt: z.number().int(),
  members: z.array(runMemberSchema).max(16),
  estimate: costBandSchema,
  /** Stated when the run did not simply finish. */
  reason: z.string().max(400).nullable(),
  /** Where the report landed, once it has. */
  reportSlug: z.string().max(120).nullable(),
});
export type Run = z.infer<typeof runSchema>;

export const runListResponseSchema = z.object({
  runs: z.array(runSchema).max(200),
  /** Server clock. Clients compute elapsed against this, never their own. */
  now: z.number().int(),
});
export type RunListResponse = z.infer<typeof runListResponseSchema>;

export const answerQuestionRequestSchema = z
  .object({
    questionId: z.string().max(64),
    answer: z.string().max(4000),
  })
  .strict();
export type AnswerQuestionRequest = z.infer<typeof answerQuestionRequestSchema>;

/**
 * Why a start was refused, before anything spent.
 *
 * The three the web mock draws, plus the two the guards already produce. Every
 * one carries `charged: false` because every one of them happens before spend —
 * and the mocks all say so in words, which is the part users actually read.
 *
 * `key-unreachable` was added by `DOS-key-vault` and is deliberately neither of
 * its neighbours. It is not `budget`, because no ceiling was involved and the
 * spend card would tell somebody to raise a limit that is untouched; and it is
 * not `no-keys`, because that card's way out is buying credits and this is the
 * one refusal that declines to spend credits on purpose — the user HAS a key
 * and believes it is paying.
 */
export const startRefusalSchema = z.object({
  kind: z.enum([
    'budget',
    'dispatch',
    'runner',
    'no-keys',
    'key-unreachable',
    'cloud-unavailable',
  ]),
  message: z.string().max(300),
  detail: z.string().max(400),
  charged: z.literal(false),
});
export type StartRefusal = z.infer<typeof startRefusalSchema>;

export const startRunResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), run: runSchema }),
  z.object({ ok: z.literal(false), refusal: startRefusalSchema }),
]);
export type StartRunResponse = z.infer<typeof startRunResponseSchema>;

// ── notification, when it lands ──────────────────────────────────────────────

export const RUN_NOTICE_KINDS = ['question', 'landed', 'failed', 'stalled'] as const;
export const runNoticeKindSchema = z.enum(RUN_NOTICE_KINDS);
export type RunNoticeKind = z.infer<typeof runNoticeKindSchema>;

export type RunNotice = {
  kind: RunNoticeKind;
  title: string;
  body: string;
};

/**
 * The push copy, from the iOS mock's own three notifications.
 *
 * Written here rather than at each surface so the Mac's local notification and
 * the phone's push cannot drift into saying different things about one event.
 */
export function noticeFor(input: {
  kind: RunNoticeKind;
  runTitle: string;
  summary?: string | null;
  questionPrompt?: string | null;
  reason?: string | null;
}): RunNotice {
  switch (input.kind) {
    case 'question':
      return {
        kind: 'question',
        title: 'One question before I spend',
        body: `${input.questionPrompt ?? 'A clarifying question is waiting.'} Tap to answer — the run is waiting.`,
      };
    case 'landed':
      return {
        kind: 'landed',
        title: `Report ready — ${input.runTitle}`,
        body: input.summary ?? 'Your report is ready to read.',
      };
    case 'failed':
      return {
        kind: 'failed',
        title: `Run failed — ${input.runTitle}`,
        body: input.reason ?? 'It stopped before producing a report.',
      };
    case 'stalled':
      return {
        kind: 'stalled',
        title: `Run stalled — ${input.runTitle}`,
        body: input.reason ?? 'No forward progress. Nothing further will happen on its own.',
      };
    default: {
      const exhaustive: never = input.kind;
      return exhaustive;
    }
  }
}
