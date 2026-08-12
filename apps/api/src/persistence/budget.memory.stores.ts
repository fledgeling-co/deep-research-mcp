import type { ProviderId } from '@dossier/contract';
import type {
  BudgetDoc,
  BudgetNotification,
  BudgetNotifierPort,
  BudgetStore,
  CommitOutcome,
  UsageDoc,
  UsageStore,
} from '../budgets/ports';

/**
 * In-memory budget and usage stores.
 *
 * Held to the same contract as the Mongo ones, and in particular `commit` is
 * genuinely conditional here — the fits-check and the increment happen inside
 * one synchronous block, so a test that races two commitments exercises the
 * guarantee production relies on rather than a weaker stand-in that always
 * passes. Same discipline as `MemoryPairingCodeStore.claim`.
 *
 * Not a production path (BP §15: hermetic unit tests, no Docker).
 */

function budgetKey(fleetId: string, provider: ProviderId): string {
  return `${fleetId}::${provider}`;
}

function usageKey(fleetId: string, provider: ProviderId, periodStart: number): string {
  return `${fleetId}::${provider}::${periodStart}`;
}

function clone(doc: UsageDoc): UsageDoc {
  return { ...doc, openRuns: doc.openRuns.map((r) => ({ ...r })) };
}

export class MemoryBudgetStore implements BudgetStore {
  private readonly rows = new Map<string, BudgetDoc>();

  listByFleet(fleetId: string): Promise<BudgetDoc[]> {
    const out: BudgetDoc[] = [];
    for (const doc of this.rows.values()) {
      if (doc.fleetId === fleetId) out.push({ ...doc });
    }
    return Promise.resolve(out);
  }

  find(fleetId: string, provider: ProviderId): Promise<BudgetDoc | null> {
    const doc = this.rows.get(budgetKey(fleetId, provider));
    return Promise.resolve(doc === undefined ? null : { ...doc });
  }

  upsert(doc: BudgetDoc): Promise<BudgetDoc> {
    this.rows.set(budgetKey(doc.fleetId, doc.provider), { ...doc });
    return Promise.resolve({ ...doc });
  }

  remove(fleetId: string, provider: ProviderId): Promise<boolean> {
    return Promise.resolve(this.rows.delete(budgetKey(fleetId, provider)));
  }
}

export class MemoryUsageStore implements UsageStore {
  private readonly rows = new Map<string, UsageDoc>();

  listByFleetForPeriod(fleetId: string, periodStarts: Map<ProviderId, number>): Promise<UsageDoc[]> {
    const out: UsageDoc[] = [];
    for (const [provider, periodStart] of periodStarts) {
      const doc = this.rows.get(usageKey(fleetId, provider, periodStart));
      if (doc !== undefined) out.push(clone(doc));
    }
    return Promise.resolve(out);
  }

  find(fleetId: string, provider: ProviderId, periodStart: number): Promise<UsageDoc | null> {
    const doc = this.rows.get(usageKey(fleetId, provider, periodStart));
    return Promise.resolve(doc === undefined ? null : clone(doc));
  }

  commit(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    runId: string;
    cents: number;
    limitCents: number | null;
  }): Promise<CommitOutcome> {
    const key = usageKey(input.fleetId, input.provider, input.periodStart);
    const existing: UsageDoc = this.rows.get(key) ?? {
      fleetId: input.fleetId,
      provider: input.provider,
      periodStart: input.periodStart,
      settledCents: 0,
      committedCents: 0,
      openRuns: [],
      warnedAt: null,
      breachedAt: null,
    };

    // Idempotency first: a retried commit for the same run must not reserve
    // twice. A network retry after a successful write is the common case here,
    // not an exotic one — the caller is a 4-to-60-minute job on a flaky link.
    if (existing.openRuns.some((r) => r.runId === input.runId)) {
      return Promise.resolve({ outcome: 'already-committed', doc: clone(existing) });
    }

    if (input.limitCents !== null) {
      const after = existing.settledCents + existing.committedCents + input.cents;
      if (after > input.limitCents) {
        return Promise.resolve({ outcome: 'no-longer-fits', doc: clone(existing) });
      }
    }

    const next: UsageDoc = {
      ...existing,
      committedCents: existing.committedCents + input.cents,
      openRuns: [...existing.openRuns, { runId: input.runId, cents: input.cents }],
    };
    this.rows.set(key, next);
    return Promise.resolve({ outcome: 'committed', doc: clone(next) });
  }

  settle(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    runId: string;
    actualCents: number;
  }): Promise<UsageDoc | null> {
    const key = usageKey(input.fleetId, input.provider, input.periodStart);
    const existing = this.rows.get(key);
    const open = existing?.openRuns.find((r) => r.runId === input.runId);
    if (existing === undefined || open === undefined) return Promise.resolve(null);

    const next: UsageDoc = {
      ...existing,
      committedCents: Math.max(0, existing.committedCents - open.cents),
      settledCents: existing.settledCents + input.actualCents,
      openRuns: existing.openRuns.filter((r) => r.runId !== input.runId),
    };
    this.rows.set(key, next);
    return Promise.resolve(clone(next));
  }

  /** Bounded, and only rows actually holding money. */
  listWithOpenRuns(limit: number): Promise<UsageDoc[]> {
    const out: UsageDoc[] = [];
    for (const doc of this.rows.values()) {
      if (doc.openRuns.length === 0) continue;
      if (out.length >= limit) break;
      out.push(clone(doc));
    }
    return Promise.resolve(out);
  }

  /**
   * Take the reservation off without recording a spend.
   *
   * The one arithmetic difference from `settle` is the one that matters:
   * `settledCents` is not in this update. A run that never ran spent nothing,
   * and a release that quietly settled zero would be indistinguishable from a
   * genuinely free run in any figure that sums settled money.
   */
  release(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    runId: string;
  }): Promise<UsageDoc | null> {
    const key = usageKey(input.fleetId, input.provider, input.periodStart);
    const existing = this.rows.get(key);
    const open = existing?.openRuns.find((r) => r.runId === input.runId);
    // No open reservation: release nothing and say so. This is what makes a
    // second sweep a no-op rather than a second credit.
    if (existing === undefined || open === undefined) return Promise.resolve(null);

    const next: UsageDoc = {
      ...existing,
      committedCents: Math.max(0, existing.committedCents - open.cents),
      openRuns: existing.openRuns.filter((r) => r.runId !== input.runId),
    };
    this.rows.set(key, next);
    return Promise.resolve(clone(next));
  }

  latchNotices(input: {
    fleetId: string;
    provider: ProviderId;
    periodStart: number;
    warnedAt: number | null;
    breachedAt: number | null;
  }): Promise<{ warnedAtBefore: number | null; breachedAtBefore: number | null }> {
    const key = usageKey(input.fleetId, input.provider, input.periodStart);
    const existing = this.rows.get(key);
    if (existing === undefined) {
      return Promise.resolve({ warnedAtBefore: null, breachedAtBefore: null });
    }
    const before = { warnedAtBefore: existing.warnedAt, breachedAtBefore: existing.breachedAt };
    this.rows.set(key, {
      ...existing,
      // A latch only moves from null to a time within a period. Keeping the
      // existing value when it is already set makes a concurrent second call a
      // no-op rather than a re-stamp, which is what the before-image reports on.
      warnedAt: existing.warnedAt ?? input.warnedAt,
      breachedAt: existing.breachedAt ?? input.breachedAt,
    });
    return Promise.resolve(before);
  }

  /** Test seam: preload a period's ledger without going through commit. */
  seed(doc: UsageDoc): void {
    this.rows.set(usageKey(doc.fleetId, doc.provider, doc.periodStart), clone(doc));
  }
}

/** Collects notifications instead of sending them. Used in dev and in tests. */
export class RecordingBudgetNotifier implements BudgetNotifierPort {
  readonly sent: BudgetNotification[] = [];

  send(notification: BudgetNotification): Promise<void> {
    this.sent.push(notification);
    return Promise.resolve();
  }
}
