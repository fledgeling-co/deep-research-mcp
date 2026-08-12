import type { Cents } from '@dossier/contract';

/**
 * The credits storage and payment ports.
 *
 * Same reasoning as `../budgets/ports`: the rules are pure and live in
 * `@dossier/contract`, so what remains is orchestration plus persistence, and
 * persistence enters through an interface because the correctness this feature
 * turns on is only testable if a test can drive the store.
 *
 * For credits that correctness is two things, and both are about money we have
 * already been paid: **a payment grants exactly once however many times its
 * webhook fires**, and **two runs started forty seconds apart cannot both fit
 * in the same last five dollars of one balance.** A mocked model asserts a
 * query was shaped a certain way; a store that really is atomic asserts the
 * outcome was right.
 */

export const CREDIT_STORE = Symbol('CreditStore');
export const CREDIT_PAYMENTS = Symbol('CreditPayments');

// ── the balance ──────────────────────────────────────────────────────────────

export type OpenCreditRun = {
  runId: string;
  /** What this run reserved, so `settle` releases exactly what was taken. */
  cents: Cents;
};

/**
 * One row per fleet. **Not per period** — unlike a budget.
 *
 * A budget is a ceiling that resets; a credit balance is money that was bought
 * and stays bought until it is spent. Keying it by period would silently expire
 * it at every month boundary, which is the opposite of the decision recorded in
 * spec §8.
 */
export type CreditDoc = {
  fleetId: string;
  /** Everything ever granted by a confirmed payment. Only ever goes up. */
  grantedCents: Cents;
  settledCents: Cents;
  committedCents: Cents;
  openRuns: OpenCreditRun[];
  /**
   * Payment ids already granted.
   *
   * The idempotency key, stored rather than inferred from the ledger: the
   * ledger row and the balance are written in one call, but a reader asking
   * "has this payment been applied" must not have to trust that a second
   * collection agrees.
   */
  appliedPayments: string[];
};

export type CreditCommitOutcome =
  | { outcome: 'committed'; doc: CreditDoc }
  /** The same run id already holds a commitment; committing again double-reserves. */
  | { outcome: 'already-committed'; doc: CreditDoc }
  /**
   * The balance moved between the decision and the write and the estimate no
   * longer fits. CP §6.14: state is re-checked at process time, and the check
   * that matters is the one inside the atomic update.
   */
  | { outcome: 'no-longer-fits'; doc: CreditDoc };

export type GrantOutcome =
  | { outcome: 'granted'; doc: CreditDoc }
  /** This payment was already applied. A webhook retried four times grants once. */
  | { outcome: 'already-applied'; doc: CreditDoc };

export interface CreditStore {
  find(fleetId: string): Promise<CreditDoc | null>;

  /**
   * Apply a confirmed payment, **iff its id has not been applied before**, in
   * ONE operation.
   *
   * A read followed by a write cannot provide this: a payment provider that
   * retries on a timeout delivers the same event twice within milliseconds, and
   * both reads would see an unapplied payment. This is the same conditional
   * update `UsageStore.commit` uses, for the same reason.
   */
  grant(input: { fleetId: string; purchaseId: string; cents: Cents }): Promise<GrantOutcome>;

  /**
   * Reserve `cents` against the balance **iff** the reservation still fits, in
   * ONE operation. The whole of the concurrency guarantee.
   */
  commit(input: { fleetId: string; runId: string; cents: Cents }): Promise<CreditCommitOutcome>;

  /**
   * Replace this run's outstanding commitment with the actual spend.
   *
   * Never refunds on failure, exactly as `UsageStore.settle` does not: the
   * provider accepted the job, so the estimate committed stands. A settle of
   * zero is a settle of zero, not a release.
   */
  settle(input: { fleetId: string; runId: string; actualCents: Cents }): Promise<CreditDoc | null>;

  /**
   * Every balance currently holding at least one open reservation, bounded.
   *
   * The credit twin of `UsageStore.listWithOpenRuns`, and needed for the same
   * reason: a reservation stranded by a pre-persistence restart is found by
   * scanning what still holds money, not by asking about a fleet nobody knows
   * to name. `limit` is required, never defaulted (CP §6.14).
   */
  listWithOpenRuns(limit: number): Promise<CreditDoc[]>;

  /**
   * Release this run's reservation. **Not a settle, and not a refund.**
   *
   * `settle` above says a settle of zero is a settle of zero. This is the other
   * case: the run never ran, so there is no actual to record. The commitment
   * comes off the balance and `settledCents` is **not** touched.
   *
   * The amount released is the one stored on the row, removed inside the same
   * conditional update that decrements the total, so a wrong caller-supplied
   * figure cannot free credits that were never reserved. Returns `null` when no
   * open reservation names the run — which is what makes a second sweep credit
   * nothing.
   */
  release(input: { fleetId: string; runId: string }): Promise<CreditDoc | null>;
}

// ── payment ──────────────────────────────────────────────────────────────────

export type TopUpIntent = {
  fleetId: string;
  cents: Cents;
};

export type TopUpStart =
  | { ok: true; checkoutUrl: string; purchaseId: string }
  | { ok: false; message: string };

/**
 * Starting a purchase. **`DOS-auth-billing` owns the producer.**
 *
 * Credits are bought with money, which is Stripe on the web and a StoreKit 2
 * consumable on iOS — both of which belong to the billing item. This port is
 * the seam, declared the same way `DOS-pairing` declared `Entitlements` for
 * this item to read, so the dependency points one way and a test can say "no
 * payment provider is configured" without standing up billing.
 *
 * There is deliberately **no `grant` on this interface.** A payment provider
 * tells us a payment succeeded; it does not tell us to add credits. The grant
 * is `CreditsService.grantFromPayment`, reachable only from a verified webhook,
 * so a compromised or merely wrong payment adapter cannot mint a balance.
 */
export interface CreditPayments {
  startTopUp(intent: TopUpIntent): Promise<TopUpStart>;
}
