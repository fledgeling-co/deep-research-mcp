import type { Cents } from '@dossier/contract';
import type { CreditDoc, CreditStore } from '../credits/ports';

/**
 * One suite, two adapters — the credit balance.
 *
 * `credits/ports.ts` names two guarantees, both about money already taken from
 * a customer: **a payment grants exactly once however many times its webhook
 * fires**, and **two runs started forty seconds apart cannot both fit in the
 * same last five dollars.** Both are concurrency claims, both live inside an
 * update filter in the Mongo adapter, and until this suite neither had ever
 * been asked of a database.
 *
 * The webhook case is the one with a real-world shape: a payment provider
 * retries on any non-2xx and on a timeout, so four deliveries of one event is
 * ordinary. Two reads of a read-then-write both see it unapplied and both
 * grant.
 */

export type CreditHarness = { fresh: () => Promise<CreditStore> };

const FLEET = 'fleet-a';
const OTHER_FLEET = 'fleet-b';

export function describeCreditStoreContract(label: string, harness: CreditHarness): void {
  describe(`CreditStore contract — ${label}`, () => {
    let store: CreditStore;

    beforeEach(async () => {
      store = await harness.fresh();
    });

    it('returns null for a fleet that has never bought credit', async () => {
      expect(await store.find(FLEET)).toBeNull();
    });

    it('grants a confirmed payment', async () => {
      const result = await store.grant({ fleetId: FLEET, purchaseId: 'pay_1', cents: 2000 as Cents });
      expect(result.outcome).toBe('granted');
      expect(result.doc.grantedCents).toBe(2000);
      expect(result.doc.appliedPayments).toEqual(['pay_1']);
    });

    it('returns the balance and nothing of the database it came from', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'pay_1', cents: 2000 as Cents });
      const found = await store.find(FLEET);
      expect(Object.keys(found ?? {})).not.toContain('_id');
      expect(Object.keys(found ?? {})).not.toContain('__v');
    });

    it('returns the same shape from grant as from a read', async () => {
      const granted = await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 100 as Cents });
      const read = await store.find(FLEET);
      expect(Object.keys(granted.doc).sort()).toEqual(Object.keys(read ?? {}).sort());
    });

    /** Four deliveries of one webhook grant once. */
    it('grants once however many times the same payment arrives', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'pay_1', cents: 2000 as Cents });
      const again = await store.grant({ fleetId: FLEET, purchaseId: 'pay_1', cents: 2000 as Cents });
      expect(again.outcome).toBe('already-applied');
      expect(again.doc.grantedCents).toBe(2000);
      expect((await store.find(FLEET))?.appliedPayments).toEqual(['pay_1']);
    });

    /** And once when they arrive together, which is what a retry storm is. */
    it('grants once when the same payment arrives concurrently', async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          store.grant({ fleetId: FLEET, purchaseId: 'pay_1', cents: 2000 as Cents }),
        ),
      );
      expect(results.filter((r) => r.outcome === 'granted')).toHaveLength(1);
      expect((await store.find(FLEET))?.grantedCents).toBe(2000);
    });

    it('accumulates distinct payments', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'pay_1', cents: 2000 as Cents });
      await store.grant({ fleetId: FLEET, purchaseId: 'pay_2', cents: 500 as Cents });
      expect((await store.find(FLEET))?.grantedCents).toBe(2500);
    });

    it('commits a reservation that fits the balance', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 2000 as Cents });
      const result = await store.commit({ fleetId: FLEET, runId: 'run_1', cents: 300 as Cents });
      expect(result.outcome).toBe('committed');
      expect(result.doc.committedCents).toBe(300);
    });

    it('refuses a reservation with no balance behind it', async () => {
      const result = await store.commit({ fleetId: FLEET, runId: 'run_1', cents: 300 as Cents });
      expect(result.outcome).toBe('no-longer-fits');
    });

    it('admits a reservation that exactly spends the balance', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 2000 as Cents });
      const result = await store.commit({ fleetId: FLEET, runId: 'run_1', cents: 2000 as Cents });
      expect(result.outcome).toBe('committed');
    });

    it('is idempotent on the run id', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 2000 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'run_1', cents: 300 as Cents });
      const again = await store.commit({ fleetId: FLEET, runId: 'run_1', cents: 300 as Cents });
      expect(again.outcome).toBe('already-committed');
      expect(again.doc.committedCents).toBe(300);
    });

    /** The port's own sentence, raced. Ten runs, a balance that fits four. */
    it('does not let two runs fit in the same last five dollars', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 4000 as Cents });
      const results = await Promise.all(
        Array.from({ length: 10 }, (_unused, index) =>
          store.commit({ fleetId: FLEET, runId: `run_${index}`, cents: 1000 as Cents }),
        ),
      );
      expect(results.filter((r) => r.outcome === 'committed')).toHaveLength(4);
      expect((await store.find(FLEET))?.committedCents).toBe(4000);
    });

    it('settles a run, releasing exactly what it reserved', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 2000 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'run_1', cents: 300 as Cents });
      const settled = await store.settle({ fleetId: FLEET, runId: 'run_1', actualCents: 180 as Cents });
      expect(settled?.committedCents).toBe(0);
      expect(settled?.settledCents).toBe(180);
      expect(settled?.openRuns).toEqual([]);
    });

    it('releases the stored reservation rather than the settled amount', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 2000 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'run_1', cents: 300 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'run_2', cents: 500 as Cents });
      const settled = await store.settle({ fleetId: FLEET, runId: 'run_1', actualCents: 5 as Cents });
      expect(settled?.committedCents).toBe(500);
    });

    /**
     * Settling a run that holds no commitment would subtract a reservation
     * never made, which is how a balance goes negative.
     */
    it('returns null settling a run that holds no reservation', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 2000 as Cents });
      expect(await store.settle({ fleetId: FLEET, runId: 'nope', actualCents: 1 as Cents })).toBeNull();
    });

    it('keeps one fleet’s balance out of another’s', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 2000 as Cents });
      expect(await store.find(OTHER_FLEET)).toBeNull();
    });

    /**
     * A balance is money that was bought and stays bought — not a ceiling that
     * resets. Asserted as the absence of any period key on the row, because
     * adding one is the change that would silently expire it monthly.
     */
    it('holds one balance per fleet with no period key', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p', cents: 2000 as Cents });
      const found = await store.find(FLEET);
      expect(Object.keys(found ?? {})).not.toContain('periodStart');
    });

    // ── finding and releasing stranded money (DOS-stranded-reservations) ──────

    /**
     * The fixture discriminates.
     *
     * The balance that must NOT come back has been granted and spent — real
     * money on the row — and differs from the one that must come back only in
     * holding no open reservation. A predicate that keyed off "this fleet has a
     * balance" passes a lazier fixture and fails this one.
     */
    it('lists only the balances still holding an open reservation', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p1', cents: 2000 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'settled-run', cents: 500 as Cents });
      await store.settle({ fleetId: FLEET, runId: 'settled-run', actualCents: 400 as Cents });

      await store.grant({ fleetId: OTHER_FLEET, purchaseId: 'p2', cents: 2000 as Cents });
      await store.commit({ fleetId: OTHER_FLEET, runId: 'open-run', cents: 700 as Cents });

      const rows = await store.listWithOpenRuns(10);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.fleetId).toBe(OTHER_FLEET);
      expect(rows[0]?.openRuns.map((r) => r.runId)).toEqual(['open-run']);
    });

    it('bounds the scan by the limit it is given', async () => {
      for (const fleet of [FLEET, OTHER_FLEET, 'fleet-c']) {
        await store.grant({ fleetId: fleet, purchaseId: `p-${fleet}`, cents: 2000 as Cents });
        await store.commit({ fleetId: fleet, runId: `r-${fleet}`, cents: 100 as Cents });
      }
      expect(await store.listWithOpenRuns(2)).toHaveLength(2);
    });

    /**
     * The arithmetic that makes a release different from a settle of zero:
     * the commitment comes off and `settledCents` does not move.
     */
    it('releases the commitment without recording a spend', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p1', cents: 2000 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'ran', cents: 300 as Cents });
      await store.settle({ fleetId: FLEET, runId: 'ran', actualCents: 250 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'never-ran', cents: 600 as Cents });

      const released = await store.release({ fleetId: FLEET, runId: 'never-ran' });

      expect(released?.committedCents).toBe(0);
      expect(released?.settledCents).toBe(250);
      expect(released?.openRuns).toEqual([]);
    });

    it('leaves other runs on the balance alone', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p1', cents: 2000 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'r1', cents: 300 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'r2', cents: 120 as Cents });

      const released = await store.release({ fleetId: FLEET, runId: 'r1' });

      expect(released?.committedCents).toBe(120);
      expect(released?.openRuns.map((r) => r.runId)).toEqual(['r2']);
    });

    /** Running the sweep twice must not credit twice. */
    it('returns null releasing a run that holds no reservation, and credits nothing', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p1', cents: 2000 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'r1', cents: 300 as Cents });

      const first = await store.release({ fleetId: FLEET, runId: 'r1' });
      const second = await store.release({ fleetId: FLEET, runId: 'r1' });

      expect(first?.committedCents).toBe(0);
      expect(second).toBeNull();
      const doc = await store.find(FLEET);
      expect(doc?.committedCents).toBe(0);
      expect(doc?.settledCents).toBe(0);
      expect(doc?.grantedCents).toBe(2000);
    });

    it('returns null releasing against a fleet with no balance at all', async () => {
      expect(await store.release({ fleetId: 'nobody', runId: 'r1' })).toBeNull();
    });

    it('stops listing a balance once its last reservation is released', async () => {
      await store.grant({ fleetId: FLEET, purchaseId: 'p1', cents: 2000 as Cents });
      await store.commit({ fleetId: FLEET, runId: 'r1', cents: 300 as Cents });
      await store.release({ fleetId: FLEET, runId: 'r1' });
      expect(await store.listWithOpenRuns(10)).toHaveLength(0);
    });
  });
}

export type { CreditDoc };
