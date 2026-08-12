import type { BudgetPeriod, Cents, KeyStorageState, ProviderId } from '@dossier/contract';

/**
 * The budgets storage ports.
 *
 * Same reasoning as `../pairing/ports`: the rules are pure and live in
 * `@dossier/contract`, so what remains here is orchestration plus persistence,
 * and persistence enters through an interface because the correctness this
 * feature turns on is only testable if a test can drive the store.
 *
 * For budgets that correctness is specifically: **two runs starting forty
 * seconds apart must not both fit in the same last five dollars**. A mocked
 * Mongoose model asserts a query was shaped a certain way; an in-memory store
 * that really is atomic asserts the outcome was right.
 */

export const BUDGET_STORE = Symbol('BudgetStore');
export const USAGE_STORE = Symbol('UsageStore');
export const BUDGET_NOTIFIER = Symbol('BudgetNotifier');
export const ACCOUNT_ZONE = Symbol('AccountZone');

// ── the configured budget, and the key that goes with it ─────────────────────

export type BudgetDoc = {
  fleetId: string;
  provider: ProviderId;
  limitCents: Cents;
  period: BudgetPeriod;
  warnThreshold: number;
  /**
   * Where the key material is. **Never the key material.** There is no field on
   * this document a secret could occupy, which is the property that makes "a
   * key is never returned by any read path" checkable rather than a promise.
   */
  keyState: KeyStorageState;
  /** `sk-••••••••••••••••3f9a`, or null. A constant-width display string. */
  maskedKey: string | null;
  updatedAt: number;
};

export interface BudgetStore {
  listByFleet(fleetId: string): Promise<BudgetDoc[]>;
  find(fleetId: string, provider: ProviderId): Promise<BudgetDoc | null>;
  /** Upsert on `{ fleetId, provider }`, which is the collection's unique index. */
  upsert(doc: BudgetDoc): Promise<BudgetDoc>;
  /** Clears the ceiling and the key reference; the usage ledger is untouched. */
  remove(fleetId: string, provider: ProviderId): Promise<boolean>;
}

// ── usage, per period ────────────────────────────────────────────────────────

/**
 * One row per `{ fleetId, provider, periodStart }`.
 *
 * The period start is part of the key rather than a field, so a rollover is an
 * insert rather than a reset: last month's ledger survives, which is what
 * `DOS-ledger` reads and what makes "the position reset but the history did
 * not" true by construction rather than by a careful update.
 */
export type OpenRun = {
  runId: string;
  /** What this run reserved, so `settle` releases exactly what was taken. */
  cents: Cents;
};

export type UsageDoc = {
  fleetId: string;
  provider: ProviderId;
  periodStart: number;
  /** Actuals reconciled by `settle`. */
  settledCents: Cents;
  /** Estimates reserved by `commit` and not yet settled. */
  committedCents: Cents;
  /**
   * Commitments still outstanding, with their amounts.
   *
   * The amount is stored rather than passed back in at settle time, because a
   * caller-supplied figure could release budget that was never reserved. The
   * run id doubles as the idempotency key for a retried commit.
   */
  openRuns: OpenRun[];
  warnedAt: number | null;
  breachedAt: number | null;
};

export type CommitOutcome =
  | { outcome: 'committed'; doc: UsageDoc }
  /** The same run id already holds a commitment; committing again would double-reserve. */
  | { outcome: 'already-committed'; doc: UsageDoc }
  /**
   * The row moved between the decision and the write and the estimate no longer
   * fits. CP §6.14: state is re-checked at process time, not at enqueue time —
   * and the check that matters is the one inside the atomic update.
   */
  | { outcome: 'no-longer-fits'; doc: UsageDoc };

export interface UsageStore {
  listByFleetForPeriod(fleetId: string, periodStarts: Map<ProviderId, number>): Promise<UsageDoc[]>;

  find(fleetId: string, provider: ProviderId, periodStart: number): Promise<UsageDoc | null>;

  /**
   * Reserve `cents` against this period **iff** the reservation still fits
   * under `limitCents`, in ONE operation.
   *
   * This is the whole of the concurrency guarantee. A read followed by a write
   * cannot provide it however carefully it is written: two requests both read
   * $5 remaining, both decide $4 fits, and both write. `limitCents` is passed
   * in rather than read from the budget row because the conditional update
   * needs it inside the same operation.
   *
   * `limitCents === null` means no ceiling — the reservation always fits.
   */
  commit(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    runId: string;
    cents: Cents;
    limitCents: Cents | null;
  }): Promise<CommitOutcome>;

  /**
   * Replace this run's outstanding commitment with the actual spend.
   *
   * Never refunds on failure: the provider accepted the job, so the estimate
   * committed to the ledger stands. The macOS mock's failed-run card states
   * exactly that — "$0.90 already committed is not refunded" — so a settle of
   * zero is a settle of zero, not a release.
   */
  settle(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    runId: string;
    actualCents: Cents;
  }): Promise<UsageDoc | null>;

  /**
   * Every usage row currently holding at least one open reservation, bounded.
   *
   * The reconciliation in `DOS-stranded-reservations` needs to find money held
   * against runs that no longer exist, and those reservations are usually in a
   * PAST period — which `listByFleetForPeriod` cannot reach, because it is
   * given the period starts up front.
   *
   * `limit` is a required argument rather than a defaulted one: an unbounded
   * scan over a money collection is the hot-path shape CP §6.14 names, and a
   * bound a caller can omit is a bound that eventually is.
   */
  listWithOpenRuns(limit: number): Promise<UsageDoc[]>;

  /**
   * Release this run's reservation. **Not a settle, and not a refund.**
   *
   * `settle` above says a settle of zero is a settle of zero — recording that a
   * run's actual spend was nothing. This is the different case: the run never
   * ran, so there is no actual to record. The commitment comes off and
   * `settledCents` is **not** touched, which is what stops a release ever being
   * counted as money spent by a query that sums settled figures.
   *
   * The amount released is the one stored on the row, removed inside the same
   * conditional update that decrements the total — releasing a caller-supplied
   * figure would let a wrong number free budget that was never reserved.
   *
   * Returns `null` when no open reservation names the run, which is what makes
   * a second sweep credit nothing. Only `DOS-stranded-reservations`'
   * reconciliation calls this, and only on evidence the run can never land.
   */
  release(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    runId: string;
  }): Promise<UsageDoc | null>;

  /**
   * Set the notice latches, returning the row as it was BEFORE the write.
   *
   * The before-image is the point: it is what makes "send exactly once" a
   * property of the database rather than of the process. Two workers racing the
   * same threshold both call this; only the one whose update actually changed a
   * null latch sees a null in the returned before-image and sends.
   */
  latchNotices(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    warnedAt: number | null;
    breachedAt: number | null;
  }): Promise<{ warnedAtBefore: number | null; breachedAtBefore: number | null }>;
}

// ── notification ─────────────────────────────────────────────────────────────

export type BudgetNotification = {
  fleetId: string;
  provider: ProviderId;
  kind: 'warn' | 'breach';
  title: string;
  body: string;
  /**
   * The account this fleet is attached to, when it is attached to one.
   *
   * Resolved HERE rather than by `apps/web`, because the account ↔ fleet link
   * lives in this API's store and `DOS-auth-billing` owns it. Before
   * `DOS-fleet-account-link`, `deliverBudgetNotice` had to guess an owner from
   * whoever had claimed a report from the fleet — its own comment said so — and
   * a fleet that had claimed nothing reported `unaddressable` however many
   * subscriptions it was paying for. Having the web re-derive an owner it cannot
   * see would have been a second account link by another name.
   *
   * Optional, and additive: a fleet with no link is exactly as addressable as it
   * was, through claimed reports.
   */
  accountId?: string;
};

/**
 * Both channels behind one port.
 *
 * The brief requires email *and* push, and the spec requires the two to carry
 * the same numbers. One port with one payload is what enforces that: there is
 * no way to compose two different sentences, because there is only one.
 *
 * A test asserts the calls rather than the network (BP §15).
 */
export interface BudgetNotifierPort {
  send(notification: BudgetNotification): Promise<void>;
}

/**
 * The account's time zone, for the calendar-month boundary.
 *
 * A port rather than a constant because `DOS-cloud-sync` owns the account
 * record this will eventually read, and a budget that rolls over at UTC
 * midnight for a user in Auckland puts twelve hours of one month's spend in the
 * next one.
 */
export interface AccountZonePort {
  forFleet(fleetId: string): Promise<string>;
}
