import type { Cents, LedgerCharge, RunLabel } from '@dossier/contract';
import type { LedgerDoc, LedgerRunDoc, LedgerStore } from '../ledger/ports';

/**
 * One suite, two adapters — the ledger.
 *
 * `ledger/ports.ts` states the correctness in one sentence: *"a committed
 * charge always has a row, exactly one row, and that row is never
 * unlabelled."* Every case below is one of the ways an adapter breaks that,
 * and each is a rule the Mongo store implements in a way no unit test can
 * reach: `$setOnInsert` for idempotence, `kind: 'run'` inside a filter rather
 * than checked after the fetch, a `$cond` aggregation pipeline for the
 * cancelled-summary rule, and an `$or` keyset because Mongo has no tuple
 * comparison.
 *
 * The keyset page is the case worth naming. A store whose sort direction
 * disagrees with its cursor comparison skips one row and repeats another, and
 * does so only when two rows share an instant — which on a ledger is a
 * retried commit, i.e. exactly the situation the row exists to survive.
 */

export type LedgerHarness = { fresh: () => Promise<LedgerStore> };

const FLEET = 'fleet-a';
const OTHER_FLEET = 'fleet-b';
const NOW = 1_700_000_000_000;
const PERIOD_START = NOW - 1_000_000;
const PERIOD_END = NOW + 1_000_000;

export function makeRunRow(overrides: Partial<LedgerRunDoc> = {}): LedgerDoc {
  return {
    fleetId: FLEET,
    entryId: 'run_1',
    kind: 'run',
    state: 'committed',
    title: 'Untitled run',
    summary: 'A research run',
    provenance: 'provisional',
    amountCents: 250 as Cents,
    at: NOW,
    periodStart: PERIOD_START,
    engine: { kind: 'provider', provider: 'gemini', tier: 'max' } as LedgerRunDoc['engine'],
    panel: null,
    charges: [],
    ...overrides,
  } as LedgerDoc;
}

export function makePurchaseRow(overrides: Record<string, unknown> = {}): LedgerDoc {
  return {
    fleetId: FLEET,
    entryId: 'pay_1',
    kind: 'credit-purchase',
    // A purchase is never `cancelled`: money either arrived, or went back.
    state: 'settled',
    title: 'Credit purchase',
    summary: '$20 of credit',
    provenance: 'provisional',
    amountCents: 2000 as Cents,
    at: NOW,
    periodStart: PERIOD_START,
    ...overrides,
  } as LedgerDoc;
}

const CHARGES: LedgerCharge[] = [{ provider: 'gemini', cents: 180 } as LedgerCharge];

export function describeLedgerStoreContract(label: string, harness: LedgerHarness): void {
  describe(`LedgerStore contract — ${label}`, () => {
    let store: LedgerStore;

    beforeEach(async () => {
      store = await harness.fresh();
    });

    it('returns null for a row that was never written', async () => {
      expect(await store.find(FLEET, 'run_1')).toBeNull();
    });

    it('round-trips a run row', async () => {
      await store.record(makeRunRow());
      const found = await store.find(FLEET, 'run_1');
      expect(found?.kind).toBe('run');
      expect(found?.amountCents).toBe(250);
      expect(found?.title).toBe('Untitled run');
    });

    it('returns the row and nothing of the database it came from', async () => {
      await store.record(makeRunRow());
      const found = await store.find(FLEET, 'run_1');
      expect(Object.keys(found ?? {})).not.toContain('_id');
      expect(Object.keys(found ?? {})).not.toContain('__v');
    });

    it('returns the same shape from record as from a read', async () => {
      const written = await store.record(makeRunRow());
      const read = await store.find(FLEET, 'run_1');
      expect(Object.keys(written).sort()).toEqual(Object.keys(read ?? {}).sort());
    });

    /**
     * Insert-only, not upsert-and-overwrite. The caller is a 4-to-60-minute job
     * on a flaky link, so a retry arriving after the run has already settled is
     * ordinary — and it must not put the original estimate back on a reconciled
     * row.
     */
    it('records once, and a retry after settlement does not undo it', async () => {
      await store.record(makeRunRow());
      await store.settle({ fleetId: FLEET, runId: 'run_1', amountCents: 180 as Cents, charges: CHARGES });
      await store.record(makeRunRow());
      const found = await store.find(FLEET, 'run_1');
      expect(found?.state).toBe('settled');
      expect(found?.amountCents).toBe(180);
    });

    it('settles to actuals, keeping the row visible at zero', async () => {
      await store.record(makeRunRow());
      const settled = await store.settle({
        fleetId: FLEET,
        runId: 'run_1',
        amountCents: 0 as Cents,
        charges: [],
      });
      expect(settled?.state).toBe('settled');
      expect(settled?.amountCents).toBe(0);
      expect(await store.find(FLEET, 'run_1')).not.toBeNull();
    });

    /**
     * `kind` is in the filter rather than checked after the fetch. A settle that
     * could reach a purchase would rewrite money that ARRIVED as though it were
     * money that was SPENT.
     */
    it('refuses to settle a credit purchase', async () => {
      await store.record(makePurchaseRow());
      const settled = await store.settle({
        fleetId: FLEET,
        runId: 'pay_1',
        amountCents: 1 as Cents,
        charges: [],
      });
      expect(settled).toBeNull();
      expect((await store.find(FLEET, 'pay_1'))?.amountCents).toBe(2000);
    });

    /** The committed estimate stands; a ledger that zeroed it would disagree
     * with the budget position it is rendered beside. */
    it('cancels without touching the amount', async () => {
      await store.record(makeRunRow());
      const cancelled = await store.cancel({
        fleetId: FLEET,
        runId: 'run_1',
        summary: 'Cancelled after 4 minutes',
      });
      expect(cancelled?.state).toBe('cancelled');
      expect(cancelled?.amountCents).toBe(250);
      expect(cancelled?.summary).toBe('Cancelled after 4 minutes');
    });

    it('refuses to cancel a credit purchase', async () => {
      await store.record(makePurchaseRow());
      expect(await store.cancel({ fleetId: FLEET, runId: 'pay_1', summary: 'no' })).toBeNull();
    });

    it('upgrades a provisional label to a generated one', async () => {
      await store.record(makeRunRow());
      const upgraded = await store.setLabel({
        fleetId: FLEET,
        runId: 'run_1',
        label: { title: 'Vector DB memory claims', summary: 'Six vendors', provenance: 'generated' } as RunLabel,
      });
      expect(upgraded?.title).toBe('Vector DB memory claims');
      expect(upgraded?.provenance).toBe('generated');
    });

    /** Never a downgrade — and a no-op rather than an error, so the row comes
     * back as it stands. Generation completing while a retry is in flight is
     * precisely when both arrive. */
    it('never replaces a generated label with a provisional one', async () => {
      await store.record(makeRunRow());
      await store.setLabel({
        fleetId: FLEET,
        runId: 'run_1',
        label: { title: 'Generated', summary: 'From the run', provenance: 'generated' } as RunLabel,
      });
      const after = await store.setLabel({
        fleetId: FLEET,
        runId: 'run_1',
        label: { title: 'Untitled run', summary: 'A research run', provenance: 'provisional' } as RunLabel,
      });
      expect(after?.title).toBe('Generated');
      expect(after?.provenance).toBe('generated');
    });

    /**
     * A cancelled row keeps the summary that explains the cancellation. A late
     * generated summary overwriting "Cancelled after 4 minutes…" leaves the
     * amount reading as a billing error.
     */
    it('keeps a cancelled row’s summary when a generated label lands late', async () => {
      await store.record(makeRunRow());
      await store.cancel({ fleetId: FLEET, runId: 'run_1', summary: 'Cancelled after 4 minutes' });
      const after = await store.setLabel({
        fleetId: FLEET,
        runId: 'run_1',
        label: { title: 'Vector DB claims', summary: 'Six vendors compared', provenance: 'generated' } as RunLabel,
      });
      expect(after?.title).toBe('Vector DB claims');
      expect(after?.summary).toBe('Cancelled after 4 minutes');
    });

    it('pages newest first', async () => {
      await store.record(makeRunRow({ entryId: 'a', at: NOW + 1 }));
      await store.record(makeRunRow({ entryId: 'b', at: NOW + 3 }));
      await store.record(makeRunRow({ entryId: 'c', at: NOW + 2 }));
      const page = await store.page({
        fleetId: FLEET,
        periodStart: PERIOD_START,
        periodEnd: PERIOD_END,
        after: null,
        limit: 10,
      });
      expect(page.map((row) => row.entryId)).toEqual(['b', 'c', 'a']);
    });

    /**
     * Two rows sharing an instant is a retried commit, which is the situation
     * the ledger exists to survive. A cursor whose comparison disagrees with the
     * sort skips one and repeats the other, and only here.
     */
    it('pages past a cursor without skipping or repeating a shared instant', async () => {
      await store.record(makeRunRow({ entryId: 'aaa', at: NOW }));
      await store.record(makeRunRow({ entryId: 'bbb', at: NOW }));
      await store.record(makeRunRow({ entryId: 'ccc', at: NOW }));
      const first = await store.page({
        fleetId: FLEET,
        periodStart: PERIOD_START,
        periodEnd: PERIOD_END,
        after: null,
        limit: 2,
      });
      const last = first[first.length - 1];
      const second = await store.page({
        fleetId: FLEET,
        periodStart: PERIOD_START,
        periodEnd: PERIOD_END,
        after: last === undefined ? null : { at: last.at, entryId: last.entryId },
        limit: 2,
      });
      const seen = [...first, ...second].map((row) => row.entryId);
      expect(seen).toEqual(['ccc', 'bbb', 'aaa']);
      expect(new Set(seen).size).toBe(3);
    });

    it('pages only within the half-open period', async () => {
      await store.record(makeRunRow({ entryId: 'inside', at: PERIOD_START }));
      await store.record(makeRunRow({ entryId: 'onTheEnd', at: PERIOD_END }));
      const page = await store.page({
        fleetId: FLEET,
        periodStart: PERIOD_START,
        periodEnd: PERIOD_END,
        after: null,
        limit: 10,
      });
      expect(page.map((row) => row.entryId)).toEqual(['inside']);
    });

    it('scopes every read to the fleet rather than trusting the caller', async () => {
      await store.record(makeRunRow());
      expect(await store.find(OTHER_FLEET, 'run_1')).toBeNull();
      const page = await store.page({
        fleetId: OTHER_FLEET,
        periodStart: PERIOD_START,
        periodEnd: PERIOD_END,
        after: null,
        limit: 10,
      });
      expect(page).toEqual([]);
    });

    /**
     * Spend only. A credit purchase belongs in the list below the bar and never
     * in the bar — folding it in makes the figure mean neither spend nor
     * turnover.
     */
    it('summarises run rows only, and counts a free run', async () => {
      await store.record(makeRunRow({ entryId: 'r1', amountCents: 250 as Cents }));
      await store.record(makeRunRow({ entryId: 'r2', amountCents: 0 as Cents }));
      await store.record(makePurchaseRow());
      expect(
        await store.summarise({ fleetId: FLEET, periodStart: PERIOD_START, periodEnd: PERIOD_END }),
      ).toEqual({ totalCents: 250, runCount: 2 });
    });

    it('summarises an empty period as zero rather than as nothing', async () => {
      expect(
        await store.summarise({ fleetId: FLEET, periodStart: PERIOD_START, periodEnd: PERIOD_END }),
      ).toEqual({ totalCents: 0, runCount: 0 });
    });

    it('does not mutate the caller’s row', async () => {
      const doc = makeRunRow();
      const before = structuredClone(doc);
      await store.record(doc);
      expect(doc).toEqual(before);
    });

    // ── the labelled reversal (DOS-stranded-reservations) ────────────────────

    /**
     * A release zeroes the money and keeps the words.
     *
     * The title surviving is the acceptance criterion, not a nicety: a charge
     * cannot be unlabelled and neither can its reversal, so a reader of the
     * ledger must still be able to see what the money had been held for.
     */
    it('releases a committed run row, zeroing it and keeping its label', async () => {
      await store.record(
        makeRunRow({
          title: 'Competitor pricing sweep',
          summary: 'A research run',
          amountCents: 250 as Cents,
          charges: [{ provider: 'gemini', cents: 250 }] as LedgerCharge[],
        }),
      );

      const released = await store.release({
        fleetId: FLEET,
        runId: 'run_1',
        summary: 'Released — this run never ran.',
      });

      expect(released?.state).toBe('settled');
      expect(released?.amountCents).toBe(0);
      expect(released?.title).toBe('Competitor pricing sweep');
      expect(released?.summary).toBe('Released — this run never ran.');
      expect(released?.kind === 'run' ? released.charges : null).toEqual([]);
    });

    it('drops a released row out of the period total', async () => {
      await store.record(makeRunRow({ amountCents: 250 as Cents }));
      await store.release({ fleetId: FLEET, runId: 'run_1', summary: 'Released.' });
      expect(
        await store.summarise({ fleetId: FLEET, periodStart: PERIOD_START, periodEnd: PERIOD_END }),
      ).toEqual({ totalCents: 0, runCount: 1 });
    });

    /**
     * A settled row records money that really moved. A reconciliation that
     * could rewrite one would be able to erase a real charge.
     */
    it('refuses to release a row that already settled', async () => {
      await store.record(makeRunRow());
      await store.settle({
        fleetId: FLEET,
        runId: 'run_1',
        amountCents: 180 as Cents,
        charges: [{ provider: 'gemini', cents: 180 }] as LedgerCharge[],
      });

      expect(
        await store.release({ fleetId: FLEET, runId: 'run_1', summary: 'Released.' }),
      ).toBeNull();

      const row = await store.find(FLEET, 'run_1');
      expect(row?.amountCents).toBe(180);
      expect(row?.state).toBe('settled');
    });

    /**
     * A cancelled run's commitment stands by design — DOS-keys-budgets §6.
     * Releasing it would be this feature quietly reversing that rule.
     */
    it('refuses to release a cancelled row', async () => {
      await store.record(makeRunRow());
      await store.cancel({ fleetId: FLEET, runId: 'run_1', summary: 'Stopped after 4 minutes.' });

      expect(
        await store.release({ fleetId: FLEET, runId: 'run_1', summary: 'Released.' }),
      ).toBeNull();

      const row = await store.find(FLEET, 'run_1');
      expect(row?.state).toBe('cancelled');
      expect(row?.amountCents).toBe(250);
      expect(row?.summary).toBe('Stopped after 4 minutes.');
    });

    /**
     * The two id namespaces are different — a run id for a run, a payment id
     * for a purchase — but one row shape holds both, so a collision is
     * representable and must not let a reconciliation rewrite a payment.
     */
    it('refuses to release a credit purchase whose id collides with a run id', async () => {
      await store.record(makePurchaseRow({ entryId: 'run_1', fleetId: FLEET }));

      expect(
        await store.release({ fleetId: FLEET, runId: 'run_1', summary: 'Released.' }),
      ).toBeNull();

      const row = await store.find(FLEET, 'run_1');
      expect(row?.kind).toBe('credit-purchase');
    });

    it('returns null releasing a row that does not exist', async () => {
      expect(
        await store.release({ fleetId: FLEET, runId: 'nobody', summary: 'Released.' }),
      ).toBeNull();
    });

    /** Running the sweep twice must amend once. */
    it('returns null on a second release and leaves the row alone', async () => {
      await store.record(makeRunRow());
      const first = await store.release({ fleetId: FLEET, runId: 'run_1', summary: 'First.' });
      const second = await store.release({ fleetId: FLEET, runId: 'run_1', summary: 'Second.' });

      expect(first?.amountCents).toBe(0);
      expect(second).toBeNull();
      expect((await store.find(FLEET, 'run_1'))?.summary).toBe('First.');
    });

    it('scopes a release to the fleet that owns the row', async () => {
      await store.record(makeRunRow());
      expect(
        await store.release({ fleetId: OTHER_FLEET, runId: 'run_1', summary: 'Released.' }),
      ).toBeNull();
      expect((await store.find(FLEET, 'run_1'))?.amountCents).toBe(250);
    });
  });
}
