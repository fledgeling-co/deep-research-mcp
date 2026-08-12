import type {
  Cents,
  LabelProvenance,
  LedgerCharge,
  LedgerEngine,
  LedgerPanel,
  LedgerPurchaseState,
  LedgerRunState,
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
 * What the row's identity column holds.
 *
 * `entryId` rather than `runId` since `DOS-credits`, because the collection now
 * holds two kinds of row and their ids come from different namespaces — a run
 * id for a run, a payment id for a purchase. Naming the column after one of
 * them would leave the other stored in a field whose name is a lie, which is
 * the sort of thing that reads fine until somebody writes a query against it.
 */
type LedgerDocBase = {
  fleetId: string;
  entryId: string;

  title: string;
  summary: string;
  provenance: LabelProvenance;

  amountCents: Cents;
  /** Epoch ms. Ordering key, with `entryId` as the tie-break. */
  at: number;
  /** The account-calendar period this row belongs to. Half-open with its end. */
  periodStart: number;
};

/**
 * One row per `{ fleetId, entryId }`, in one of two shapes.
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
 *
 * A union rather than a wide row with optional columns: a purchase carrying an
 * engine is then not merely wrong, it does not typecheck.
 */
export type LedgerRunDoc = LedgerDocBase & {
  kind: 'run';
  state: LedgerRunState;
  engine: LedgerEngine;
  panel: LedgerPanel | null;
  charges: LedgerCharge[];
};

export type LedgerPurchaseDoc = LedgerDocBase & {
  kind: 'credit-purchase';
  state: LedgerPurchaseState;
};

export type LedgerDoc = LedgerRunDoc | LedgerPurchaseDoc;

export type LedgerPageQuery = {
  fleetId: string;
  /** Half-open `[periodStart, periodEnd)`, as `periodWindow` produces it. */
  periodStart: number;
  periodEnd: number;
  /** Exclusive keyset position, or null for the first page. */
  after: { at: number; entryId: string } | null;
  limit: number;
};

export interface LedgerStore {
  /**
   * Write the row for a committed charge, or for a confirmed purchase.
   * **Idempotent on `{fleetId, entryId}`.**
   *
   * A retried commit must produce one transaction, not two — the caller is a
   * 4-to-60-minute job on a flaky link, so a retry after a successful write is
   * the common case and not an exotic one. The same holds twice over for a
   * payment webhook, which the provider retries on any non-2xx and on a
   * timeout. `findOne` then `create` is the race CP §6.3 names; this is an
   * upsert that only sets on insert, so a retry returns the row that already
   * exists rather than overwriting a row that has since settled.
   */
  record(doc: LedgerDoc): Promise<LedgerDoc>;

  find(fleetId: string, entryId: string): Promise<LedgerDoc | null>;

  /**
   * Reconcile to actuals. A free run settles at zero and stays visible.
   *
   * Run rows only. A settle that could reach a purchase would let a
   * reconciliation rewrite money that arrived rather than money that was spent.
   */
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
   * budget position it is displayed next to. Run rows only: a purchase is
   * never `cancelled`, which the contract's own state split already says.
   */
  cancel(input: { fleetId: string; runId: string; summary: string }): Promise<LedgerDoc | null>;

  /**
   * Record that a reservation was released because its run never ran.
   *
   * **Not a refund, and the distinction is the whole of `DOS-stranded-reservations`.**
   * `cancel` above records a run that stopped after it started, where the
   * committed estimate stands. This records money held against a run that never
   * existed — no work, no tokens, no report — so the amount goes to zero and
   * the charges empty.
   *
   * **Conditional on `committed`**, in the update's own filter rather than in a
   * check before it. A settled row records money that really moved and a
   * cancelled row records a commitment that deliberately stands; a
   * reconciliation may rewrite neither. That condition is also what makes a
   * second sweep amend nothing and return `null`.
   *
   * `title` and `provenance` survive; only the summary is replaced. A charge
   * cannot be unlabelled and neither can its reversal (APPS-00 § The ledger is
   * legible), so the words saying what the run was for stay and the summary
   * says why the money went back.
   */
  release(input: { fleetId: string; runId: string; summary: string }): Promise<LedgerDoc | null>;

  /** Upgrade a provisional label once generation lands. Never a downgrade. */
  setLabel(input: { fleetId: string; runId: string; label: RunLabel }): Promise<LedgerDoc | null>;

  /** Newest first. Returns at most `limit` rows, of either kind. */
  page(query: LedgerPageQuery): Promise<LedgerDoc[]>;

  /**
   * Totals across the WHOLE period, not the page, and **over run rows only**.
   *
   * The mock's period bar reads `$58.60 across 11 runs` above four rows. A
   * summary computed from the page would render that as `$9.35 across 4 runs`
   * and be wrong in a way nobody notices until they scroll. A summary that also
   * counted credit purchases would be wrong in a worse way: the figure would
   * mean neither spend nor turnover, on the one screen where somebody is
   * reconciling money.
   */
  summarise(input: {
    fleetId: string;
    periodStart: number;
    periodEnd: number;
  }): Promise<{ totalCents: Cents; runCount: number }>;
}
