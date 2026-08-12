import type { Cents, ProviderId } from '@dossier/contract';
import type { BudgetDoc, BudgetStore, UsageDoc, UsageStore } from '../budgets/ports';

/**
 * One suite, two adapters — budgets and the usage ledger.
 *
 * `budgets/ports.ts` states the correctness in one sentence: **two runs
 * starting forty seconds apart must not both fit in the same last five
 * dollars.** That is not a shape guarantee and no mocked model can check it.
 * Here it is asserted by racing concurrent commits against a real limit and
 * counting what got through — the only assertion that can tell a fits-check
 * inside an update filter from a read followed by a write.
 *
 * The latch is the same kind of claim: `latchNotices` returns the row as it was
 * BEFORE the write, so that of two workers crossing one threshold, exactly one
 * sees a null and exactly one email is sent. A store that reported the after-image,
 * or that re-stamped an already-set latch, sends two — and both stores are
 * checked here for it.
 */

export type BudgetHarness = {
  fresh: () => Promise<{ budgets: BudgetStore; usage: UsageStore }>;
};

const FLEET = 'fleet-a';
const OTHER_FLEET = 'fleet-b';
const PROVIDER = 'gemini' as ProviderId;
const OTHER_PROVIDER = 'perplexity' as ProviderId;
const PERIOD = 1_700_000_000_000;

export function makeBudget(overrides: Partial<BudgetDoc> = {}): BudgetDoc {
  return {
    fleetId: FLEET,
    provider: PROVIDER,
    limitCents: 4000 as Cents,
    /**
     * A period the contract actually declares, which this fixture did not have.
     *
     * It read `'monthly' as BudgetDoc['period']` — a value in neither
     * `SELECTABLE_BUDGET_PERIODS` nor `BUDGET_PERIODS`, forced past the compiler
     * by the cast. So the shared store contract was proving that both adapters
     * round-trip a period no client can decode and no read path can label, and
     * the `as` is what let it: a widening cast on a literal defeats exactly the
     * check the union type exists to perform.
     *
     * Found by the `period` enum added to `budget.schemas.ts`
     * (`spec-DOS-budget-period-picker` §5) failing this suite — which is the
     * negative control CLAUDE.md asks for, arriving on its own: the guard has
     * now been shown to produce both answers rather than only the green one.
     */
    period: 'calendar-month',
    warnThreshold: 0.8,
    keyState: 'not-provided' as BudgetDoc['keyState'],
    maskedKey: null,
    updatedAt: PERIOD,
    ...overrides,
  };
}

const usageKey = { fleetId: FLEET, provider: PROVIDER, periodStart: PERIOD };

export function describeBudgetStoreContract(label: string, harness: BudgetHarness): void {
  describe(`BudgetStore contract — ${label}`, () => {
    let store: BudgetStore;

    beforeEach(async () => {
      store = (await harness.fresh()).budgets;
    });

    it('returns null for a provider with no budget', async () => {
      expect(await store.find(FLEET, PROVIDER)).toBeNull();
    });

    it('round-trips a budget', async () => {
      await store.upsert(makeBudget());
      const found = await store.find(FLEET, PROVIDER);
      expect(found?.limitCents).toBe(4000);
      expect(found?.warnThreshold).toBe(0.8);
      expect(found?.period).toBe('calendar-month');
    });

    it('returns the document and nothing of the database it came from', async () => {
      await store.upsert(makeBudget());
      const found = await store.find(FLEET, PROVIDER);
      expect(Object.keys(found ?? {})).not.toContain('_id');
      expect(Object.keys(found ?? {})).not.toContain('__v');
    });

    it('returns the same shape from upsert as from a read', async () => {
      const written = await store.upsert(makeBudget());
      const read = await store.find(FLEET, PROVIDER);
      expect(Object.keys(written).sort()).toEqual(Object.keys(read ?? {}).sort());
    });

    it('is idempotent on the fleet and provider together', async () => {
      await store.upsert(makeBudget());
      await store.upsert(makeBudget({ limitCents: 9000 as Cents }));
      const all = await store.listByFleet(FLEET);
      expect(all).toHaveLength(1);
      expect(all[0]?.limitCents).toBe(9000);
    });

    it('holds one budget per provider', async () => {
      await store.upsert(makeBudget());
      await store.upsert(makeBudget({ provider: OTHER_PROVIDER }));
      expect(await store.listByFleet(FLEET)).toHaveLength(2);
    });

    it('scopes every read to the fleet rather than trusting the caller', async () => {
      await store.upsert(makeBudget());
      expect(await store.listByFleet(OTHER_FLEET)).toEqual([]);
      expect(await store.find(OTHER_FLEET, PROVIDER)).toBeNull();
    });

    /**
     * There is no field on `BudgetDoc` a secret could occupy, which is what
     * makes "a key is never returned by any read path" checkable rather than a
     * promise. Asserted on the stored document so a schema that grew one would
     * be caught here rather than in a review.
     */
    it('stores a key reference and never key material', async () => {
      await store.upsert(makeBudget({ keyState: 'held-in-cloud' as BudgetDoc['keyState'], maskedKey: 'sk-••••3f9a' }));
      const found = await store.find(FLEET, PROVIDER);
      expect(found?.maskedKey).toBe('sk-••••3f9a');
      expect(Object.keys(found ?? {})).not.toContain('key');
      expect(Object.keys(found ?? {})).not.toContain('apiKey');
      expect(Object.keys(found ?? {})).not.toContain('secret');
    });

    it('removes a budget, and reports whether there was one', async () => {
      await store.upsert(makeBudget());
      expect(await store.remove(FLEET, PROVIDER)).toBe(true);
      expect(await store.find(FLEET, PROVIDER)).toBeNull();
      expect(await store.remove(FLEET, PROVIDER)).toBe(false);
    });

    it('does not mutate the caller’s document', async () => {
      const doc = makeBudget();
      const before = structuredClone(doc);
      await store.upsert(doc);
      expect(doc).toEqual(before);
    });
  });

  describe(`UsageStore contract — ${label}`, () => {
    let store: UsageStore;

    beforeEach(async () => {
      store = (await harness.fresh()).usage;
    });

    it('returns null for a period with no usage', async () => {
      expect(await store.find(FLEET, PROVIDER, PERIOD)).toBeNull();
    });

    it('commits a reservation that fits', async () => {
      const result = await store.commit({ ...usageKey, runId: 'run_1', cents: 300, limitCents: 4000 });
      expect(result.outcome).toBe('committed');
      expect(result.doc.committedCents).toBe(300);
      expect(result.doc.openRuns).toEqual([{ runId: 'run_1', cents: 300 }]);
    });

    it('commits without a limit', async () => {
      const result = await store.commit({ ...usageKey, runId: 'run_1', cents: 999_999, limitCents: null });
      expect(result.outcome).toBe('committed');
    });

    it('refuses a reservation that no longer fits', async () => {
      await store.commit({ ...usageKey, runId: 'run_1', cents: 3800, limitCents: 4000 });
      const result = await store.commit({ ...usageKey, runId: 'run_2', cents: 300, limitCents: 4000 });
      expect(result.outcome).toBe('no-longer-fits');
      expect(result.doc.committedCents).toBe(3800);
    });

    it('admits a reservation that exactly reaches the limit', async () => {
      const result = await store.commit({ ...usageKey, runId: 'run_1', cents: 4000, limitCents: 4000 });
      expect(result.outcome).toBe('committed');
    });

    /**
     * A retried commit for the same run must not reserve twice. The caller is a
     * 4-to-60-minute job on a flaky link, so a retry after a successful write is
     * the common case rather than an exotic one.
     */
    it('is idempotent on the run id', async () => {
      await store.commit({ ...usageKey, runId: 'run_1', cents: 300, limitCents: 4000 });
      const again = await store.commit({ ...usageKey, runId: 'run_1', cents: 300, limitCents: 4000 });
      expect(again.outcome).toBe('already-committed');
      expect(again.doc.committedCents).toBe(300);
      expect(again.doc.openRuns).toHaveLength(1);
    });

    /**
     * The port's own sentence, as an assertion.
     *
     * Ten runs race for a limit that fits four. A store whose fits-check is a
     * read followed by a write lets more than four through and overspends the
     * user's ceiling — and passes every sequential case above.
     */
    it('does not let two runs fit in the same last five dollars', async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_unused, index) =>
          store.commit({ ...usageKey, runId: `run_${index}`, cents: 1000, limitCents: 4000 }),
        ),
      );
      const committed = results.filter((r) => r.outcome === 'committed');
      expect(committed).toHaveLength(4);
      expect((await store.find(FLEET, PROVIDER, PERIOD))?.committedCents).toBe(4000);
    });

    it('settles a run, releasing exactly what it reserved', async () => {
      await store.commit({ ...usageKey, runId: 'run_1', cents: 300, limitCents: 4000 });
      const settled = await store.settle({ ...usageKey, runId: 'run_1', actualCents: 180 });
      expect(settled?.committedCents).toBe(0);
      expect(settled?.settledCents).toBe(180);
      expect(settled?.openRuns).toEqual([]);
    });

    /**
     * The amount released is the one stored on the row. Releasing a
     * caller-supplied figure would let a wrong number free budget that was never
     * reserved.
     */
    it('releases the stored reservation rather than the settled amount', async () => {
      await store.commit({ ...usageKey, runId: 'run_1', cents: 300, limitCents: 4000 });
      await store.commit({ ...usageKey, runId: 'run_2', cents: 500, limitCents: 4000 });
      const settled = await store.settle({ ...usageKey, runId: 'run_1', actualCents: 5 });
      expect(settled?.committedCents).toBe(500);
      expect(settled?.settledCents).toBe(5);
    });

    it('returns null settling a run that holds no reservation', async () => {
      expect(await store.settle({ ...usageKey, runId: 'nope', actualCents: 10 })).toBeNull();
    });

    it('reads a period across several providers in one call', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      await store.commit({
        fleetId: FLEET,
        provider: OTHER_PROVIDER,
        periodStart: PERIOD,
        runId: 'r2',
        cents: 200,
        limitCents: null,
      });
      const rows = await store.listByFleetForPeriod(
        FLEET,
        new Map([
          [PROVIDER, PERIOD],
          [OTHER_PROVIDER, PERIOD],
        ]),
      );
      expect(rows).toHaveLength(2);
    });

    it('answers a read for no providers with no rows', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      expect(await store.listByFleetForPeriod(FLEET, new Map())).toEqual([]);
    });

    it('keeps a period’s ledger separate from the next period’s', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      const next = await store.commit({
        ...usageKey,
        periodStart: PERIOD + 1,
        runId: 'r2',
        cents: 50,
        limitCents: null,
      });
      expect(next.doc.committedCents).toBe(50);
      expect((await store.find(FLEET, PROVIDER, PERIOD))?.committedCents).toBe(100);
    });

    it('returns the usage row and nothing of the database it came from', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      const found = await store.find(FLEET, PROVIDER, PERIOD);
      expect(Object.keys(found ?? {})).not.toContain('_id');
      expect(Object.keys(found ?? {})).not.toContain('__v');
    });

    /**
     * The before-image is the whole mechanism. Whoever sees the null is the one
     * who sends, so "exactly one email" is a property of the store rather than
     * of the process.
     */
    it('reports the latch as it was before the write', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      const first = await store.latchNotices({ ...usageKey, warnedAt: 5, breachedAt: null });
      expect(first.warnedAtBefore).toBeNull();
      const second = await store.latchNotices({ ...usageKey, warnedAt: 9, breachedAt: null });
      expect(second.warnedAtBefore).not.toBeNull();
      expect((await store.find(FLEET, PROVIDER, PERIOD))?.warnedAt).toBe(5);
    });

    it('latches warn and breach independently', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      await store.latchNotices({ ...usageKey, warnedAt: 5, breachedAt: null });
      const breach = await store.latchNotices({ ...usageKey, warnedAt: null, breachedAt: 7 });
      expect(breach.breachedAtBefore).toBeNull();
      const row = await store.find(FLEET, PROVIDER, PERIOD);
      expect(row?.warnedAt).toBe(5);
      expect(row?.breachedAt).toBe(7);
    });

    /** Of N workers crossing one threshold together, exactly one may send. */
    it('lets exactly one concurrent latcher see the null', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          store.latchNotices({ ...usageKey, warnedAt: 5, breachedAt: null }),
        ),
      );
      expect(results.filter((r) => r.warnedAtBefore === null)).toHaveLength(1);
    });

    // ── finding and releasing stranded money (DOS-stranded-reservations) ──────

    /**
     * The fixture is chosen so a wrong predicate fails.
     *
     * The row that must NOT come back has real money on it — 50 settled cents —
     * and differs from the row that must come back only in holding no open
     * reservation. A filter that keyed off "this row has any money", or off the
     * row merely existing, passes a naive fixture and fails this one. Round 5's
     * substring bug survived because every fixture matched it.
     */
    it('lists only the rows still holding an open reservation', async () => {
      await store.commit({ ...usageKey, runId: 'settled-run', cents: 100, limitCents: null });
      await store.settle({ ...usageKey, runId: 'settled-run', actualCents: 50 });

      const holding = { fleetId: FLEET, provider: OTHER_PROVIDER, periodStart: PERIOD };
      await store.commit({ ...holding, runId: 'open-run', cents: 200, limitCents: null });

      const rows = await store.listWithOpenRuns(10);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.provider).toBe(OTHER_PROVIDER);
      expect(rows[0]?.openRuns.map((r) => r.runId)).toEqual(['open-run']);
    });

    it('bounds the scan by the limit it is given', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 10, limitCents: null });
      await store.commit({
        fleetId: FLEET,
        provider: OTHER_PROVIDER,
        periodStart: PERIOD,
        runId: 'r2',
        cents: 10,
        limitCents: null,
      });
      await store.commit({
        fleetId: OTHER_FLEET,
        provider: PROVIDER,
        periodStart: PERIOD,
        runId: 'r3',
        cents: 10,
        limitCents: null,
      });
      expect(await store.listWithOpenRuns(2)).toHaveLength(2);
    });

    it('crosses fleets, because a stranded reservation names no fleet in advance', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 10, limitCents: null });
      await store.commit({
        fleetId: OTHER_FLEET,
        provider: PROVIDER,
        periodStart: PERIOD,
        runId: 'r2',
        cents: 10,
        limitCents: null,
      });
      const fleets = (await store.listWithOpenRuns(10)).map((r) => r.fleetId).sort();
      expect(fleets).toEqual([FLEET, OTHER_FLEET]);
    });

    /**
     * The arithmetic that makes a release different from a settle of zero.
     *
     * `committedCents` falls by exactly what was reserved and `settledCents`
     * does not move at all — a run that never ran spent nothing, so a release
     * must never appear in a total of money spent.
     */
    it('releases the commitment without recording a spend', async () => {
      await store.commit({ ...usageKey, runId: 'ran', cents: 100, limitCents: null });
      await store.settle({ ...usageKey, runId: 'ran', actualCents: 70 });
      await store.commit({ ...usageKey, runId: 'never-ran', cents: 300, limitCents: null });

      const released = await store.release({ ...usageKey, runId: 'never-ran' });

      expect(released?.committedCents).toBe(0);
      expect(released?.settledCents).toBe(70);
      expect(released?.openRuns).toEqual([]);
    });

    it('releases the stored reservation, not a figure a caller supplied', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 250, limitCents: null });
      const released = await store.release({ ...usageKey, runId: 'r1' });
      expect(released?.committedCents).toBe(0);
    });

    it('leaves other runs on the row alone', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      await store.commit({ ...usageKey, runId: 'r2', cents: 40, limitCents: null });
      const released = await store.release({ ...usageKey, runId: 'r1' });
      expect(released?.committedCents).toBe(40);
      expect(released?.openRuns.map((r) => r.runId)).toEqual(['r2']);
    });

    /** Running the sweep twice must not credit twice. */
    it('returns null releasing a run that holds no reservation, and credits nothing', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      const first = await store.release({ ...usageKey, runId: 'r1' });
      const second = await store.release({ ...usageKey, runId: 'r1' });

      expect(first?.committedCents).toBe(0);
      expect(second).toBeNull();
      const row = await store.find(FLEET, PROVIDER, PERIOD);
      expect(row?.committedCents).toBe(0);
      expect(row?.settledCents).toBe(0);
    });

    it('returns null releasing against a period with no row at all', async () => {
      expect(await store.release({ ...usageKey, runId: 'nobody' })).toBeNull();
    });

    it('stops listing a row once its last reservation is released', async () => {
      await store.commit({ ...usageKey, runId: 'r1', cents: 100, limitCents: null });
      await store.release({ ...usageKey, runId: 'r1' });
      expect(await store.listWithOpenRuns(10)).toHaveLength(0);
    });
  });
}

export type { UsageDoc };
