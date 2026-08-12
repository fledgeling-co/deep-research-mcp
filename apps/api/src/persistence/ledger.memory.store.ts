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

function key(fleetId: string, entryId: string): string {
  return `${fleetId}::${entryId}`;
}

function clone(doc: LedgerDoc): LedgerDoc {
  return doc.kind === 'run' ? { ...doc, charges: doc.charges.map((c) => ({ ...c })) } : { ...doc };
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
  return a.entryId < b.entryId ? 1 : a.entryId > b.entryId ? -1 : 0;
}

export class MemoryLedgerStore implements LedgerStore {
  private readonly rows = new Map<string, LedgerDoc>();

  record(doc: LedgerDoc): Promise<LedgerDoc> {
    const existing = this.rows.get(key(doc.fleetId, doc.entryId));
    // Insert-only. A retry after a successful write must not overwrite a row
    // that has since settled or been cancelled with the original estimate.
    if (existing !== undefined) return Promise.resolve(clone(existing));
    this.rows.set(key(doc.fleetId, doc.entryId), clone(doc));
    return Promise.resolve(clone(doc));
  }

  find(fleetId: string, entryId: string): Promise<LedgerDoc | null> {
    const doc = this.rows.get(key(fleetId, entryId));
    return Promise.resolve(doc === undefined ? null : clone(doc));
  }

  settle(input: {
    fleetId: string;
    runId: string;
    amountCents: Cents;
    charges: LedgerCharge[];
  }): Promise<LedgerDoc | null> {
    const existing = this.rows.get(key(input.fleetId, input.runId));
    // Run rows only. A settle reaching a purchase would rewrite money that
    // arrived as though it were money that was spent.
    if (existing === undefined || existing.kind !== 'run') return Promise.resolve(null);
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
    if (existing === undefined || existing.kind !== 'run') return Promise.resolve(null);
    // The amount is deliberately not in this update.
    const next: LedgerDoc = { ...existing, state: 'cancelled', summary: input.summary };
    this.rows.set(key(input.fleetId, input.runId), next);
    return Promise.resolve(clone(next));
  }

  /**
   * Record that a reservation was released because its run never ran.
   *
   * Conditional on `committed`, which is what makes it safe to call from a
   * sweep: a row that already settled records real money and a cancelled row
   * records a commitment that deliberately stands, and neither may be rewritten
   * by a reconciliation. A second release finds a `settled` row and returns
   * null, so running the sweep twice amends once.
   *
   * `title` and `provenance` survive. The brief's rule is that a charge cannot
   * be unlabelled and neither can its reversal — so the words that said what
   * the run was for stay, and the summary is replaced with why the money went
   * back.
   */
  release(input: { fleetId: string; runId: string; summary: string }): Promise<LedgerDoc | null> {
    const existing = this.rows.get(key(input.fleetId, input.runId));
    if (existing === undefined || existing.kind !== 'run') return Promise.resolve(null);
    if (existing.state !== 'committed') return Promise.resolve(null);
    const next: LedgerDoc = {
      ...existing,
      state: 'settled',
      amountCents: 0,
      charges: [],
      summary: input.summary,
    };
    this.rows.set(key(input.fleetId, input.runId), next);
    return Promise.resolve(clone(next));
  }

  setLabel(input: { fleetId: string; runId: string; label: RunLabel }): Promise<LedgerDoc | null> {
    const existing = this.rows.get(key(input.fleetId, input.runId));
    if (existing === undefined || existing.kind !== 'run') return Promise.resolve(null);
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
            (doc) => doc.at < after.at || (doc.at === after.at && doc.entryId < after.entryId),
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
      // Spend only. A credit purchase is in the list below the bar and not in
      // the bar: folding it in would make the figure mean neither spend nor
      // turnover.
      if (doc.kind !== 'run') continue;
      totalCents += doc.amountCents;
      // A free run counts. The header's run count must reconcile with the list,
      // and hiding zero-cost runs from the count is how it stops doing so.
      runCount += 1;
    }
    return Promise.resolve({ totalCents, runCount });
  }
}
