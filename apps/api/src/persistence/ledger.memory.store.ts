import type { Cents, LedgerCharge, RunLabel } from '@dossier/contract';
import { upgradeLabel } from '@dossier/contract';
import type { LedgerDoc, LedgerPageQuery, LedgerStore } from '../ledger/ports';

/**
 * The in-memory ledger store.
 *
 * Held to the same contract as the Mongo one, and in particular `record` is
 * genuinely insert-only here: a second call for the same run returns the
 * existing row untouched rather than overwriting it. A test that retries a
 * commit therefore exercises the guarantee production relies on rather than a
 * weaker stand-in that always passes.
 *
 * Not a production path (BP §15: hermetic unit tests, no Docker).
 */

function key(fleetId: string, runId: string): string {
  return `${fleetId}::${runId}`;
}

function clone(doc: LedgerDoc): LedgerDoc {
  return { ...doc, charges: doc.charges.map((c) => ({ ...c })) };
}

/**
 * Newest first, tie-broken on `runId` DESCENDING.
 *
 * The tie-break is load-bearing rather than tidy: a panel dispatches several
 * runs in the same millisecond, and without a total order two rows can swap
 * places between two reads — which makes a keyset cursor skip one row and
 * repeat another. The direction must match the Mongo sort exactly.
 */
function newestFirst(a: LedgerDoc, b: LedgerDoc): number {
  if (a.at !== b.at) return b.at - a.at;
  return a.runId < b.runId ? 1 : a.runId > b.runId ? -1 : 0;
}

export class MemoryLedgerStore implements LedgerStore {
  private readonly rows = new Map<string, LedgerDoc>();

  record(doc: LedgerDoc): Promise<LedgerDoc> {
    const existing = this.rows.get(key(doc.fleetId, doc.runId));
    // Insert-only. A retry after a successful write must not overwrite a row
    // that has since settled or been cancelled with the original estimate.
    if (existing !== undefined) return Promise.resolve(clone(existing));
    this.rows.set(key(doc.fleetId, doc.runId), clone(doc));
    return Promise.resolve(clone(doc));
  }

  find(fleetId: string, runId: string): Promise<LedgerDoc | null> {
    const doc = this.rows.get(key(fleetId, runId));
    return Promise.resolve(doc === undefined ? null : clone(doc));
  }

  settle(input: {
    fleetId: string;
    runId: string;
    amountCents: Cents;
    charges: LedgerCharge[];
  }): Promise<LedgerDoc | null> {
    const existing = this.rows.get(key(input.fleetId, input.runId));
    if (existing === undefined) return Promise.resolve(null);
    const next: LedgerDoc = {
      ...existing,
      state: 'settled',
      amountCents: input.amountCents,
      charges: input.charges.map((c) => ({ ...c })),
    };
    this.rows.set(key(input.fleetId, input.runId), next);
    return Promise.resolve(clone(next));
  }

  cancel(input: { fleetId: string; runId: string; summary: string }): Promise<LedgerDoc | null> {
    const existing = this.rows.get(key(input.fleetId, input.runId));
    if (existing === undefined) return Promise.resolve(null);
    // The amount is deliberately not in this update.
    const next: LedgerDoc = { ...existing, state: 'cancelled', summary: input.summary };
    this.rows.set(key(input.fleetId, input.runId), next);
    return Promise.resolve(clone(next));
  }

  setLabel(input: { fleetId: string; runId: string; label: RunLabel }): Promise<LedgerDoc | null> {
    const existing = this.rows.get(key(input.fleetId, input.runId));
    if (existing === undefined) return Promise.resolve(null);
    const merged = upgradeLabel(
      { title: existing.title, summary: existing.summary, provenance: existing.provenance },
      input.label,
    );
    const next: LedgerDoc = {
      ...existing,
      title: merged.title,
      // A cancelled row's summary explains the cancellation. A late-arriving
      // generated summary must not overwrite that explanation and leave the
      // amount looking like a billing error.
      summary: existing.state === 'cancelled' ? existing.summary : merged.summary,
      provenance: merged.provenance,
    };
    this.rows.set(key(input.fleetId, input.runId), next);
    return Promise.resolve(clone(next));
  }

  page(query: LedgerPageQuery): Promise<LedgerDoc[]> {
    const inPeriod = [...this.rows.values()]
      .filter(
        (doc) =>
          doc.fleetId === query.fleetId &&
          doc.at >= query.periodStart &&
          doc.at < query.periodEnd,
      )
      .sort(newestFirst);

    const after = query.after;
    const started =
      after === null
        ? inPeriod
        : inPeriod.filter(
            (doc) => doc.at < after.at || (doc.at === after.at && doc.runId < after.runId),
          );

    return Promise.resolve(started.slice(0, query.limit).map(clone));
  }

  summarise(input: {
    fleetId: string;
    periodStart: number;
    periodEnd: number;
  }): Promise<{ totalCents: Cents; runCount: number }> {
    let totalCents = 0;
    let runCount = 0;
    for (const doc of this.rows.values()) {
      if (doc.fleetId !== input.fleetId) continue;
      if (doc.at < input.periodStart || doc.at >= input.periodEnd) continue;
      totalCents += doc.amountCents;
      // A free run counts. The header's run count must reconcile with the list,
      // and hiding zero-cost runs from the count is how it stops doing so.
      runCount += 1;
    }
    return Promise.resolve({ totalCents, runCount });
  }
}
