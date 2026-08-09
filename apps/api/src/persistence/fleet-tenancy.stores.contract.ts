import type { FleetTenancy } from '@dossier/contract';
import type { FleetTenancyStore } from '../billing/ports';

/**
 * One suite, two adapters — the tenancy history.
 *
 * What it is checking is mostly what this collection REFUSES to be. It is not a
 * second answer to "who holds this fleet now": a row exists only because a
 * tenancy ended, so there is nothing here to read as the present tense, and the
 * interface has no method that could be mistaken for `accountFor`. The cases
 * below pin the two properties that make that true — that a fleet held and
 * released twice by one account is two rows rather than one overwritten row,
 * and that both reads are ordered by when a tenancy ended rather than by when
 * it began.
 *
 * The ordering case is the one a plausible adapter gets wrong. Sorting by
 * `linkedAt` looks equivalent and is not: an account that attached early and
 * released late is a different row from one that attached late and released
 * early, and a support engineer asking "who had this most recently" is asking
 * about the second date.
 */

export type TenancyHarness = {
  fresh: () => Promise<FleetTenancyStore>;
};

const FLEET = 'flt_loft';
const OTHER_FLEET = 'flt_studio';
const ALICE = 'acct_alice';
const BOB = 'acct_bob';

function tenancy(overrides: Partial<FleetTenancy> = {}): FleetTenancy {
  return {
    fleetId: FLEET,
    accountId: ALICE,
    linkedAt: 1_754_000_000_000,
    releasedAt: 1_754_900_000_000,
    endedBy: 'holder',
    actor: null,
    ...overrides,
  };
}

export function describeFleetTenancyStoreContract(label: string, harness: TenancyHarness): void {
  describe(`the fleet tenancy history (${label})`, () => {
    let tenancies: FleetTenancyStore;

    beforeEach(async () => {
      tenancies = await harness.fresh();
    });

    it('has nothing to say about a fleet that was never released', async () => {
      expect(await tenancies.forFleet(FLEET, 10)).toEqual([]);
      expect(await tenancies.forAccount(ALICE, 10)).toEqual([]);
    });

    it('records who held a fleet, and how the tenancy ended', async () => {
      await tenancies.record(tenancy({ endedBy: 'admin', actor: 'ops@example.com' }));

      const [row] = await tenancies.forFleet(FLEET, 10);
      expect(row).toMatchObject({
        fleetId: FLEET,
        accountId: ALICE,
        endedBy: 'admin',
        actor: 'ops@example.com',
      });
    });

    it('answers from the account side with the same evidence', async () => {
      await tenancies.record(tenancy());
      expect(await tenancies.forAccount(ALICE, 10)).toHaveLength(1);
      expect(await tenancies.forAccount(BOB, 10)).toEqual([]);
    });

    /**
     * Two tenancies, not one row overwritten. An adapter keyed on
     * `{fleetId, accountId}` would collapse these and erase the history the
     * collection exists for — the same account can attach and release a fleet
     * as often as it likes, and each of those really happened.
     */
    it('keeps every tenancy, including a repeat by the same account', async () => {
      await tenancies.record(tenancy({ linkedAt: 1, releasedAt: 2 }));
      await tenancies.record(tenancy({ linkedAt: 3, releasedAt: 4 }));

      expect(await tenancies.forFleet(FLEET, 10)).toHaveLength(2);
    });

    /** Most recently ENDED first — not most recently begun. */
    it('orders by when the tenancy ended', async () => {
      // Attached first, released last: the long tenancy.
      await tenancies.record(tenancy({ accountId: ALICE, linkedAt: 1, releasedAt: 100 }));
      // Attached later, released earlier: the brief one.
      await tenancies.record(tenancy({ accountId: BOB, linkedAt: 50, releasedAt: 60 }));

      const rows = await tenancies.forFleet(FLEET, 10);
      expect(rows.map((row) => row.accountId)).toEqual([ALICE, BOB]);
    });

    it('keeps two fleets apart', async () => {
      await tenancies.record(tenancy({ fleetId: FLEET }));
      await tenancies.record(tenancy({ fleetId: OTHER_FLEET }));

      expect(await tenancies.forFleet(FLEET, 10)).toHaveLength(1);
      expect(await tenancies.forFleet(OTHER_FLEET, 10)).toHaveLength(1);
    });

    /**
     * The collection grows without bound by design, so both reads are bounded
     * by the caller's limit (CP §6.14) — and the limit keeps the NEWEST rows,
     * because a page that dropped the most recent tenancy would answer the one
     * question it is asked with the one row that cannot help.
     */
    it('bounds the read, keeping the newest', async () => {
      for (let index = 0; index < 5; index += 1) {
        await tenancies.record(tenancy({ linkedAt: index, releasedAt: index * 10 }));
      }

      const rows = await tenancies.forFleet(FLEET, 2);
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.releasedAt)).toEqual([40, 30]);
    });
  });
}
