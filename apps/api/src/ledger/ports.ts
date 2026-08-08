import type {
  Cents,
  LabelProvenance,
  LedgerCharge,
  LedgerEngine,
  LedgerPanel,
  LedgerState,
  RunLabel,
} from '@dossier/contract';

/**
 * The ledger storage port.
 *
 * Same reasoning as `../budgets/ports`: the rules are pure and live in
 * `@dossier/contract`, so what remains is orchestration plus persistence, and
 * persistence enters through an interface because the correctness this feature
 * turns on is only testable if a test can drive the store.
 *
 * For the ledger that correctness is specifically: **a committed charge always
 * has a row, exactly one row, and that row is never unlabelled.** A mocked
 * Mongoose model asserts that a query was shaped a certain way. An in-memory
 * store that is really idempotent asserts that a retried commit produced one
 * transaction rather than two.
 */

export const LEDGER_STORE = Symbol('LedgerStore');

/**
 * One row per `{ fleetId, runId }`.
 *
 * The label is stored flat rather than as a nested object because it is the
 * field most likely to be queried and projected later (a search over titles is
 * the obvious next ask), and because a nested `label.title` in a `$set`
 * alongside a sibling `$set` on `label` is the Mongo path-conflict CP §6.14
 * names.
 *
 * `periodStart` is denormalised onto the row. The alternative is deriving the
 * period from `at` at query time, which cannot use an index and would make the
 * period summary a collection scan on every read of a screen the clients poll.
 */
export type LedgerDoc = {
  fleetId: string;
  runId: string;

  title: string;
  summary: string;
  provenance: LabelProvenance;

  /** The whole run's charge. Always the sum of `charges`. */
  amountCents: Cents;
  state: LedgerState;
  /** Epoch ms. Ordering key, with `runId` as the tie-break. */
  at: number;
  /** The account-calendar period this row belongs to. Half-open with its end. */
  periodStart: number;

  engine: LedgerEngine;
  panel: LedgerPanel | null;
  charges: LedgerCharge[];
};

export type LedgerPageQuery = {
  fleetId: string;
  /** Half-open `[periodStart, periodEnd)`, as `periodWindow` produces it. */
  periodStart: number;
  periodEnd: number;
  /** Exclusive keyset position, or null for the first page. */
  after: { at: number; runId: string } | null;
  limit: number;
};

export interface LedgerStore {
  /**
   * Write the row for a committed charge. **Idempotent on `{fleetId, runId}`.**
   *
   * A retried commit must produce one transaction, not two — the caller is a
   * 4-to-60-minute job on a flaky link, so a retry after a successful write is
   * the common case and not an exotic one. `findOne` then `create` is the race
   * CP §6.3 names; this is an upsert that only sets on insert, so a retry
   * returns the row that already exists rather than overwriting a row that has
   * since settled.
   */
  record(doc: LedgerDoc): Promise<LedgerDoc>;

  find(fleetId: string, runId: string): Promise<LedgerDoc | null>;

  /** Reconcile to actuals. A free run settles at zero and stays visible. */
  settle(input: {
    fleetId: string;
    runId: string;
    amountCents: Cents;
    charges: LedgerCharge[];
  }): Promise<LedgerDoc | null>;

  /**
   * Mark cancelled and replace the summary. **The amount is not touched.**
   *
   * The committed estimate stands — `UsageStore.settle` already refuses to
   * refund on failure, and a ledger that zeroed the row would disagree with the
   * budget position it is displayed next to.
   */
  cancel(input: { fleetId: string; runId: string; summary: string }): Promise<LedgerDoc | null>;

  /** Upgrade a provisional label once generation lands. Never a downgrade. */
  setLabel(input: { fleetId: string; runId: string; label: RunLabel }): Promise<LedgerDoc | null>;

  /** Newest first. Returns at most `limit` rows. */
  page(query: LedgerPageQuery): Promise<LedgerDoc[]>;

  /**
   * Totals across the WHOLE period, not the page.
   *
   * The mock's period bar reads `$58.60 across 11 runs` above four rows. A
   * summary computed from the page would render that as `$9.35 across 4 runs`
   * and be wrong in a way nobody notices until they scroll.
   */
  summarise(input: {
    fleetId: string;
    periodStart: number;
    periodEnd: number;
  }): Promise<{ totalCents: Cents; runCount: number }>;
}
