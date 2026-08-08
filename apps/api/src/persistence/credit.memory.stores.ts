import type { Cents } from '@dossier/contract';
import { PAYMENTS_NOT_CONNECTED } from '@dossier/contract';
import type {
  CreditCommitOutcome,
  CreditDoc,
  CreditPayments,
  CreditStore,
  GrantOutcome,
  TopUpStart,
} from '../credits/ports';

/**
 * The in-memory credit store.
 *
 * Held to the same contract as a database-backed one would be, and in
 * particular `grant` is genuinely applied-once here and `commit` genuinely
 * refuses a reservation that no longer fits. A test that delivers one payment
 * webhook four times therefore exercises the guarantee production relies on
 * rather than a weaker stand-in that always passes.
 *
 * Not a production path (BP §15: hermetic unit tests, no Docker).
 */

function empty(fleetId: string): CreditDoc {
  return {
    fleetId,
    grantedCents: 0,
    settledCents: 0,
    committedCents: 0,
    openRuns: [],
    appliedPayments: [],
  };
}

function clone(doc: CreditDoc): CreditDoc {
  return {
    ...doc,
    openRuns: doc.openRuns.map((run) => ({ ...run })),
    appliedPayments: [...doc.appliedPayments],
  };
}

export class MemoryCreditStore implements CreditStore {
  private readonly rows = new Map<string, CreditDoc>();

  find(fleetId: string): Promise<CreditDoc | null> {
    const doc = this.rows.get(fleetId);
    return Promise.resolve(doc === undefined ? null : clone(doc));
  }

  grant(input: { fleetId: string; purchaseId: string; cents: Cents }): Promise<GrantOutcome> {
    const doc = this.rows.get(input.fleetId) ?? empty(input.fleetId);
    if (doc.appliedPayments.includes(input.purchaseId)) {
      return Promise.resolve({ outcome: 'already-applied', doc: clone(doc) });
    }
    const next: CreditDoc = {
      ...doc,
      grantedCents: doc.grantedCents + input.cents,
      appliedPayments: [...doc.appliedPayments, input.purchaseId],
    };
    this.rows.set(input.fleetId, next);
    return Promise.resolve({ outcome: 'granted', doc: clone(next) });
  }

  commit(input: { fleetId: string; runId: string; cents: Cents }): Promise<CreditCommitOutcome> {
    const doc = this.rows.get(input.fleetId) ?? empty(input.fleetId);
    if (doc.openRuns.some((run) => run.runId === input.runId)) {
      return Promise.resolve({ outcome: 'already-committed', doc: clone(doc) });
    }

    const available = doc.grantedCents - doc.settledCents - doc.committedCents;
    if (input.cents > available) {
      return Promise.resolve({ outcome: 'no-longer-fits', doc: clone(doc) });
    }

    const next: CreditDoc = {
      ...doc,
      committedCents: doc.committedCents + input.cents,
      openRuns: [...doc.openRuns, { runId: input.runId, cents: input.cents }],
    };
    this.rows.set(input.fleetId, next);
    return Promise.resolve({ outcome: 'committed', doc: clone(next) });
  }

  settle(input: { fleetId: string; runId: string; actualCents: Cents }): Promise<CreditDoc | null> {
    const doc = this.rows.get(input.fleetId);
    if (doc === undefined) return Promise.resolve(null);
    const open = doc.openRuns.find((run) => run.runId === input.runId);
    // Settling a run that holds no commitment would subtract a reservation that
    // was never made, which is how a balance goes negative.
    if (open === undefined) return Promise.resolve(null);

    const next: CreditDoc = {
      ...doc,
      settledCents: doc.settledCents + input.actualCents,
      committedCents: doc.committedCents - open.cents,
      openRuns: doc.openRuns.filter((run) => run.runId !== input.runId),
    };
    this.rows.set(input.fleetId, next);
    return Promise.resolve(clone(next));
  }
}

/**
 * No payment provider. **Refuses, and grants nothing.**
 *
 * `DOS-auth-billing` owns Stripe and StoreKit; until it lands this is the
 * honest answer, and it is stated rather than blank. There is deliberately no
 * development shortcut that adds credits without a payment: a top-up button
 * that raises a balance while charging nobody reports success for work it never
 * did, which BP §26 names as shipping a broken feature as a working one.
 */
export class UnconnectedCreditPayments implements CreditPayments {
  startTopUp(): Promise<TopUpStart> {
    return Promise.resolve({ ok: false, message: PAYMENTS_NOT_CONNECTED });
  }
}
