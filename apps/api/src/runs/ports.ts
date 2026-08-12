import type {
  ClarifyingQuestion,
  DeliveryHealth,
  LiveActivityContentState,
  NoticeDeathReason,
  Run,
  RunState,
} from '@dossier/contract';

/**
 * The run storage ports.
 *
 * Same reasoning as the pairing and budgets ports: the rules are pure and live
 * in `@dossier/contract`, so what is left here is orchestration plus
 * persistence, and persistence enters through an interface because the
 * correctness this feature turns on is only testable if a test can drive it.
 *
 * For runs that correctness is specifically: **a run must never be reported
 * done while a member is unaccounted for**, and **a question must reach whoever
 * started the run**. Both are outcomes rather than call shapes, so a mocked
 * model would assert the wrong thing.
 */

export const RUN_STORE = Symbol('RunStore');
export const QUESTION_STORE = Symbol('QuestionStore');
export const RUN_NOTICE_STORE = Symbol('RunNoticeStore');
export const RUN_NOTIFIER = Symbol('RunNotifier');
export const RUN_ACTIVITY_NOTIFIER = Symbol('RunActivityNotifier');

/**
 * The revision a document carries before it has ever been stored.
 *
 * Zero means *I did not read this from the store*, so a `save` carrying it is an
 * insert and conflicts if the row is already there. A stored revision is always
 * at least 1, which is what makes the two cases distinguishable without a second
 * method and without a flag.
 */
export const UNSTORED_REVISION = 0;

/**
 * A write that was based on a document which has since moved on.
 *
 * The whole point of this type is that it is **not silent**. A whole-document
 * write with no condition on it lets two writers that read the same revision
 * both report success while one of the two changes is gone — a run reporting
 * progress on a timer and a runner raising a clarifying question are exactly
 * that pair, and the lost one is the question the run is then waiting on for
 * ever.
 *
 * Losing is therefore an error the caller can act on rather than an outcome it
 * cannot see. `RunsService` re-reads and re-applies; a conflict that survives
 * that surfaces as 409, which is a request worth repeating rather than a bug
 * report.
 */
export class RevisionConflictError extends Error {
  constructor(
    readonly collection: 'run' | 'question',
    readonly id: string,
    readonly expected: number,
  ) {
    super(
      expected === UNSTORED_REVISION
        ? `${collection} ${id} already exists`
        : `${collection} ${id} has moved on from revision ${expected}`,
    );
    this.name = 'RevisionConflictError';
  }
}

export type RunDoc = Run & {
  /** The authorisation scope for every query, taken from the credential. */
  fleetId: string;
  /**
   * Optimistic-concurrency token, advanced by every accepted write.
   *
   * Storage bookkeeping rather than client data: `toRun` is an explicit mapper
   * and does not carry it over the wire.
   */
  revision: number;
};

export interface RunStore {
  listByFleet(fleetId: string, limit: number): Promise<RunDoc[]>;
  find(fleetId: string, runId: string): Promise<RunDoc | null>;
  /**
   * Writes a run on `{ fleetId, id }`, **only if it is still at the revision the
   * caller read**, and returns it at its new revision.
   *
   * `UNSTORED_REVISION` inserts. Anything else updates, and matches nothing
   * unless the stored document is still exactly there.
   *
   * A write that does not match raises `RevisionConflictError` and stores
   * nothing. That is the guarantee, and it is stated here rather than in an
   * adapter because both adapters have to honour it: a store that quietly
   * applied a stale write would satisfy every other line of this port.
   */
  save(doc: RunDoc): Promise<RunDoc>;
}

export type QuestionDoc = ClarifyingQuestion & {
  fleetId: string;
  /** Which devices it was delivered to, and which of them is the origin. */
  deliveredTo: { deviceId: string; deviceName: string; isOrigin: boolean }[];
  /** Same token, same rule — see `RunDoc.revision`. */
  revision: number;
};

export interface QuestionStore {
  open(fleetId: string, runId: string): Promise<QuestionDoc | null>;
  find(fleetId: string, questionId: string): Promise<QuestionDoc | null>;
  /**
   * The same conditional write as `RunStore.save`, and here for the same reason
   * rather than for symmetry: two devices may answer one question inside a
   * single round trip, and "read it, see it is unanswered, write the answer" is
   * a check that a second writer can walk straight through. The loser conflicts,
   * re-reads, and finds the answer that did land.
   */
  save(doc: QuestionDoc): Promise<QuestionDoc>;
}

/**
 * Where a notice goes out.
 *
 * `DOS-widgets` and `DOS-auth-billing` own the transports; this feature owns
 * deciding what is sent and to whom, so the port is narrow on purpose. A
 * failure to notify must never fail the run — losing a report because a push
 * did not go out would be a strange inversion of what matters.
 */
export interface RunNotifier {
  notify(input: {
    fleetId: string;
    deviceIds: string[];
    title: string;
    body: string;
    runId: string;
    kind: string;
  }): Promise<void>;
}

/**
 * The notice outbox — where a notice waits between being decided and arriving.
 *
 * `DOS-run-persistence` wrote the rows and said the port belonged to whoever
 * built the transport: *"nothing in `apps/api` reads a notice back, so this
 * shape is storage rather than vocabulary. The transport that drains it will
 * need it in a port of its own, and that is its brief to write."* This is that
 * port.
 *
 * It exists because `RunNotifier.notify` returns `Promise<void>` and a notice
 * had no identity. "Record, then send, then mark" needs something to mark, and
 * a store is the smallest thing that can carry one.
 *
 * The retry policy is NOT here. It is `decideNoticeOutcome` in the contract, a
 * pure function of a `PushDelivery`, and this port only stores what that
 * function decided — so a store cannot quietly hold a second opinion about what
 * makes a notice dead.
 */
/**
 * What every notice has, whatever it is a notice OF.
 *
 * The row is called a *run* notice because when it was written that is the only
 * thing it could be about. `DOS-delivery-observability` gave it two more
 * producers and kept the name — a collection rename is a data migration bought
 * for a cosmetic gain — so "run" here is the outbox's historical name rather
 * than a claim about every row. `channel` is the claim.
 */
type StoredNoticeBase = {
  id: string;
  fleetId: string;
  kind: string;
  createdAt: number;
  /** How many sends have been attempted, including the inline one. */
  attempts: number;
  /** Not before this instant. A claim leases it forward; a retry backs it off. */
  nextAttemptAt: number;
  sentAt: number | null;
  deadAt: number | null;
  deadReason: NoticeDeathReason | null;
  /** The last transport failure, for the log line that explains a burial. */
  lastError: string | null;
};

/**
 * The Live Activity half of a stored notice: a whole content state, not two
 * strings. Carried verbatim so a replay sends exactly what was decided.
 */
export type StoredActivityPayload = {
  state: LiveActivityContentState;
  /** Never `start` — only the phone starts an Activity (`RunActivityNotifier`). */
  event: 'update' | 'end';
  staleAtMillis: number | null;
  dismissAtMillis: number | null;
};

/**
 * A notice in the outbox, discriminated by which producer put it there.
 *
 * A union rather than a flat row with nullable everything, because the three
 * shapes differ in ways a sender must not get wrong and a `string | null` on a
 * run notice would need an assertion at every read. Two of those differences are
 * load-bearing:
 *
 * - **`deviceIds` distinguishes "the whole fleet" from "nobody".**
 *   `PushService.alertDevices` documents the rule: omitting the list addresses
 *   the fleet, `[]` addresses nobody, "and the two must never collapse into each
 *   other". A budget notice is fleet-wide and stores `null`; a run notice always
 *   stores the real list `routeQuestion` or `notifyFleet` produced.
 * - **A budget notice has no run.** Inventing one would be a lie the collapse id
 *   would then have to keep, since a budget collapses per provider and kind.
 *
 * The union also makes the sender's dispatch exhaustive, which is the guard this
 * repo has already been bitten without: the fleet ledger records "an exhaustive
 * refusal map missing a kind a sibling had added" as a defect that existed on no
 * branch and passed on every one.
 */
export type RunNotice =
  | (StoredNoticeBase & {
      channel: 'run';
      runId: string;
      title: string;
      body: string;
      /**
       * The port's own array, verbatim. Not expanded into a row per device:
       * fan-out is `PushService`'s, and a notice is delivered when it reached
       * *somebody* — which is what a run notice means. `DOS-run-persistence`
       * made this choice for the schema and it survives contact with the
       * transport.
       */
      deviceIds: string[];
      payload: null;
    })
  | (StoredNoticeBase & {
      channel: 'budget';
      runId: null;
      title: string;
      body: string;
      /** Fleet-wide. See the union's comment — this is not `[]`. */
      deviceIds: null;
      payload: { provider: string };
    })
  | (StoredNoticeBase & {
      channel: 'activity';
      runId: string;
      /** An Activity carries a content state; these are empty and unread. */
      title: string;
      body: string;
      /** Addressed by run, not by device. */
      deviceIds: null;
      payload: StoredActivityPayload;
    });

/** What a caller supplies. Every field of the delivery state is the store's. */
export type NewRunNotice =
  | Pick<
      Extract<RunNotice, { channel: 'run' }>,
      'channel' | 'fleetId' | 'runId' | 'kind' | 'title' | 'body' | 'deviceIds' | 'createdAt'
    >
  | Pick<
      Extract<RunNotice, { channel: 'budget' }>,
      'channel' | 'fleetId' | 'kind' | 'title' | 'body' | 'payload' | 'createdAt'
    >
  | Pick<
      Extract<RunNotice, { channel: 'activity' }>,
      'channel' | 'fleetId' | 'runId' | 'kind' | 'payload' | 'createdAt'
    >;

export interface RunNoticeStore {
  /**
   * Append the intent, **already claimed** by the caller that is about to send
   * it — one attempt counted and the lease running.
   *
   * Not "unsent and due immediately", which was the obvious shape and is wrong:
   * a drain sweeping between the append and the send would find a due notice
   * and deliver it twice. An append is a claim, and the symmetry is the point —
   * both the inline path and the drained path hand the sender a leased row
   * whose attempt is already counted, so the two cannot diverge.
   *
   * **An `activity` notice supersedes rather than stacks.** Appending one
   * discards any unsent, unburied activity row for the same run, because a Live
   * Activity payload is a *snapshot* and a durable queue of stale snapshots is
   * durability making the product worse — a retry four minutes late would paint
   * old progress over a run that has since finished. The key is the one APNs
   * already collapses on (`apnsCollapseId(runId)`, the `end` included), so the
   * outbox and the wire agree about what is redundant. Discarded rather than
   * buried: it was never delivered and is replaced by a strictly better row for
   * the same surface, which is exactly what a collapse id does on the wire.
   *
   * An alert — `run` or `budget` — stacks, unchanged. Those are events, and two
   * of them are two things that happened.
   */
  append(notice: NewRunNotice): Promise<RunNotice>;

  /**
   * Claim up to `limit` notices that are due, leasing each in the same
   * operation that increments its attempt count.
   *
   * The lease is the whole of the "two drains do not send one notice twice"
   * guarantee, and it has to be one operation for the reason
   * `PairingCodeStore.claim` does: a `find` followed by an `update` cannot
   * provide it however carefully it is written (CP §6.3). It also means a
   * process that dies mid-send loses nothing — the lease lapses and the next
   * sweep picks the notice up, which is this feature applied to its own drain.
   *
   * **Not scoped by fleet**, and it is the only read here that is not. That is
   * the same departure `pruneDeadPushToken` documents: the scope rule (CP §4
   * A01) stops a *caller* reaching a tenant it did not authenticate as, and a
   * sweeper has no caller. A drain that took a fleet would need something to
   * tell it which fleets exist, which is a second sweep to write the first one.
   */
  claimDue(nowMillis: number, limit: number): Promise<RunNotice[]>;

  markSent(id: string, sentAt: number): Promise<void>;

  /** Back off and stay findable. */
  reschedule(id: string, nextAttemptAt: number, lastError: string | null): Promise<void>;

  /** Terminal, and never silent: the reason is stored, not only logged. */
  bury(
    id: string,
    deadAt: number,
    reason: NoticeDeathReason,
    lastError: string | null,
  ): Promise<void>;

  /** Fleet-scoped in the query, like every other read in this repo. */
  listByFleet(fleetId: string, limit: number): Promise<RunNotice[]>;

  /**
   * What the outbox is doing, aggregated for an operator.
   *
   * The read `DOS-notice-durability` §8.1 left unwritten: `deadAt` and
   * `deadReason` were recorded and the only reader was a log line. This is the
   * reader, and it is an aggregate on purpose — it answers "what is dying, and
   * is the drain keeping up", which are deployment questions, and it therefore
   * returns **no fleet id, no run id and no address** (spec §6).
   *
   * Not fleet-scoped, and it is the second read here that is not, for the same
   * reason `claimDue` is not: a sweep has no caller and there is no tenant whose
   * console this appears on. Unlike `claimDue`, it also returns nothing that
   * could identify one.
   */
  health(input: {
    sinceMillis: number;
    nowMillis: number;
    /** How many of the newest actionable burials to sample. */
    limit: number;
  }): Promise<DeliveryHealth>;

  /**
   * Delete **settled** notices that finished at or before `before`. Returns how
   * many rows went.
   *
   * Three properties, and each of them is load-bearing
   * (`DOS-retention-sweepers` §4.3):
   *
   * **Settled only.** A row qualifies when it has a `sentAt` or a `deadAt`. An
   * unsent, unburied notice is invisible here at any age and under any operator
   * setting — which is what makes a retention sweep structurally unable to lose
   * a notice, rather than merely unlikely to. Nothing accumulates in that set
   * for ever either: `decideNoticeOutcome` buries on a deadline, so every row
   * reaches a terminal state eventually.
   *
   * **The oracle is the TERMINAL timestamp, not `createdAt`.** A notice created
   * three months ago and delivered this morning is a delivery from this morning,
   * and the operator view's window is about when things finished.
   *
   * **Bounded**, per CP §6.14, for the same reason `claimDue` is: an unbounded
   * delete over a backlog is one long operation against the store, and the next
   * sweep is an hour away.
   *
   * No lock is needed against `claimDue`. A claimed row is unsent and unburied,
   * so the two filters are disjoint however the timers coincide.
   */
  purgeSettled(before: number, limit: number): Promise<number>;
}

/**
 * Where a run's Live Activity is driven from.
 *
 * A **second** port rather than a widened `RunNotifier`, and the reason is that
 * the two address different things. A notice is addressed to devices and says
 * two strings; an Activity is addressed to a RUN and carries the whole content
 * state its widget renders. Folding the second into the first would give one
 * port two shapes and force every caller of the simple one to know about the
 * complicated one.
 *
 * The narrowness is the same promise the notifier makes: this decides nothing
 * about run state. It receives a state that was already decided and puts it on
 * the wire.
 */
export interface RunActivityNotifier {
  update(input: {
    fleetId: string;
    runId: string;
    state: LiveActivityContentState;
    /** `end` is terminal and carries a dismissal. Never `start` — only the phone starts one. */
    event: 'update' | 'end';
    /** Epoch millis after which iOS dims a live Activity. Null on an end. */
    staleAtMillis?: number | null;
    /** Epoch millis at which an ended Activity leaves the screen. */
    dismissAtMillis?: number | null;
  }): Promise<void>;
}

/** How many runs a fleet read returns. Bounded, per CP §6.14's hot-path rule. */
export const MAX_RUNS_RETURNED = 100;

/** Terminal states, so a caller cannot reopen a settled run. */
export const TERMINAL_RUN_STATES: ReadonlySet<RunState> = new Set<RunState>([
  'done',
  'failed',
  'cancelled',
  'stalled',
]);
