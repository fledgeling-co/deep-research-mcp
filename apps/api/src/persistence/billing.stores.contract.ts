import type { EntitlementSource, PlanId } from '@dossier/contract';
import type { EntitlementDoc, EntitlementStore, FleetLinkStore } from '../billing/ports';

/**
 * One suite, two adapters — entitlements and the fleet→account link.
 *
 * The case that carries the risk is `adoptFleetRecords`. Both stores put
 * `accountId: null` in the FILTER rather than checking it after a fetch,
 * because a post-fetch check is one refactor away from letting an account adopt
 * a subscription already bound to somebody else — broken access control with a
 * payment attached to it (CP §4 A01). A contract that only adopted the
 * unclaimed row would pass against either implementation; the case below plants
 * a record already owned by another account and asserts it is left alone.
 */

export type BillingHarness = {
  fresh: () => Promise<{
    entitlements: EntitlementStore;
    links: FleetLinkStore;
    /**
     * Write a row the way a version of this app BEFORE `adoptedAt` existed
     * would have: with no such field at all, rather than with an explicit null.
     *
     * It belongs to the harness rather than to the store because no production
     * path can produce one any more — which is exactly why the legacy shape has
     * to be planted to be tested. Each leg plants it in the way its own backend
     * makes real: the memory store spreads the object it is given, and the Mongo
     * leg writes through the driver so Mongoose cannot apply the schema default
     * that would defeat the point.
     */
    plantUnstamped: (doc: Omit<EntitlementDoc, 'adoptedAt'>) => Promise<void>;
  }>;
};

const FLEET = 'fleet-a';
const OTHER_FLEET = 'fleet-b';
const ACCOUNT = 'acct_1';
const OTHER_ACCOUNT = 'acct_2';
const NOW = 1_700_000_000_000;

export function makeEntitlement(overrides: Partial<EntitlementDoc> = {}): EntitlementDoc {
  return {
    source: 'stripe' as EntitlementSource,
    sourceKey: 'sub_1',
    accountId: ACCOUNT,
    fleetId: null,
    planId: 'cloud-monthly' as PlanId,
    currentPeriodEnd: NOW + 2_592_000_000,
    graceUntil: null,
    revokedAt: null,
    cancelAtPeriodEnd: false,
    sequence: 1,
    adoptedAt: null,
    updatedAt: NOW,
    ...overrides,
  };
}

export function describeBillingStoreContract(label: string, harness: BillingHarness): void {
  describe(`EntitlementStore contract — ${label}`, () => {
    let store: EntitlementStore;

    beforeEach(async () => {
      store = (await harness.fresh()).entitlements;
    });

    it('returns null for a subscription that was never written', async () => {
      expect(await store.find('stripe' as EntitlementSource, 'sub_1')).toBeNull();
    });

    it('round-trips an entitlement', async () => {
      await store.upsert(makeEntitlement());
      const found = await store.find('stripe' as EntitlementSource, 'sub_1');
      expect(found?.planId).toBe('cloud-monthly');
      expect(found?.accountId).toBe(ACCOUNT);
      expect(found?.cancelAtPeriodEnd).toBe(false);
    });

    it('returns the row and nothing of the database it came from', async () => {
      await store.upsert(makeEntitlement());
      const found = await store.find('stripe' as EntitlementSource, 'sub_1');
      expect(Object.keys(found ?? {})).not.toContain('_id');
      expect(Object.keys(found ?? {})).not.toContain('__v');
    });

    it('returns the same shape from upsert as from a read', async () => {
      const written = await store.upsert(makeEntitlement());
      const read = await store.find('stripe' as EntitlementSource, 'sub_1');
      expect(Object.keys(written).sort()).toEqual(Object.keys(read ?? {}).sort());
    });

    /** Both tills retry on every non-2xx and every timeout. */
    it('is idempotent on the source and its key together', async () => {
      await store.upsert(makeEntitlement());
      await store.upsert(makeEntitlement({ sequence: 2, cancelAtPeriodEnd: true }));
      expect(await store.listForAccount(ACCOUNT)).toHaveLength(1);
      expect((await store.find('stripe' as EntitlementSource, 'sub_1'))?.sequence).toBe(2);
    });

    it('keys on the source as well as the key', async () => {
      await store.upsert(makeEntitlement());
      await store.upsert(makeEntitlement({ source: 'apple' as EntitlementSource }));
      expect(await store.listForAccount(ACCOUNT)).toHaveLength(2);
    });

    it('lists an account’s records', async () => {
      await store.upsert(makeEntitlement());
      await store.upsert(makeEntitlement({ sourceKey: 'sub_2', accountId: OTHER_ACCOUNT }));
      const rows = await store.listForAccount(ACCOUNT);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.sourceKey).toBe('sub_1');
    });

    /**
     * A StoreKit purchase made before sign-in is bound to the FLEET. Once
     * adopted the record is the account's, so it must leave this list.
     */
    it('lists only unadopted fleet records', async () => {
      await store.upsert(makeEntitlement({ sourceKey: 'sub_f', accountId: null, fleetId: FLEET }));
      await store.upsert(makeEntitlement({ sourceKey: 'sub_g', accountId: ACCOUNT, fleetId: FLEET }));
      const rows = await store.listForFleet(FLEET);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.sourceKey).toBe('sub_f');
    });

    it('adopts a fleet’s unclaimed records and reports how many', async () => {
      await store.upsert(makeEntitlement({ sourceKey: 'sub_f', accountId: null, fleetId: FLEET }));
      expect(await store.adoptFleetRecords(FLEET, ACCOUNT)).toBe(1);
      expect((await store.find('stripe' as EntitlementSource, 'sub_f'))?.accountId).toBe(ACCOUNT);
      expect(await store.listForFleet(FLEET)).toEqual([]);
    });

    /**
     * The case with a payment attached to it. A record already bound to another
     * account is another account's subscription; re-binding it is the IDOR this
     * flow is shaped to avoid.
     */
    it('never adopts a record already bound to another account', async () => {
      await store.upsert(
        makeEntitlement({ sourceKey: 'sub_owned', accountId: OTHER_ACCOUNT, fleetId: FLEET }),
      );
      expect(await store.adoptFleetRecords(FLEET, ACCOUNT)).toBe(0);
      expect((await store.find('stripe' as EntitlementSource, 'sub_owned'))?.accountId).toBe(
        OTHER_ACCOUNT,
      );
    });

    it('adopts nothing for a fleet with no records', async () => {
      expect(await store.adoptFleetRecords(OTHER_FLEET, ACCOUNT)).toBe(0);
    });

    /**
     * The stamp release depends on. Without it, release would have to infer
     * "was adopted" from `{fleetId, accountId}`, which is a different set.
     */
    it('stamps what it adopts', async () => {
      await store.upsert(makeEntitlement({ sourceKey: 'sub_f', accountId: null, fleetId: FLEET }));
      await store.adoptFleetRecords(FLEET, ACCOUNT);
      expect((await store.find('stripe' as EntitlementSource, 'sub_f'))?.adoptedAt).toEqual(
        expect.any(Number),
      );
    });

    it('gives back exactly what it adopted, and reports how many', async () => {
      await store.upsert(makeEntitlement({ sourceKey: 'sub_f', accountId: null, fleetId: FLEET }));
      await store.adoptFleetRecords(FLEET, ACCOUNT);

      expect(await store.releaseFleetRecords(FLEET, ACCOUNT)).toBe(1);
      const back = await store.find('stripe' as EntitlementSource, 'sub_f');
      expect(back?.accountId).toBeNull();
      expect(back?.adoptedAt).toBeNull();
      // The whole point: the machines can read it again.
      expect(await store.listForFleet(FLEET)).toHaveLength(1);
    });

    /**
     * The case the stamp exists for, and the one an inferred filter gets wrong.
     *
     * `apply` sets `accountId = stored?.accountId ?? event.accountId`, so a
     * fleet-bound record whose next Apple notification carries an
     * `appAccountToken` acquires its account from Apple and was never adopted.
     * Releasing it would hand that person's subscription back to the fleet for
     * the next account to adopt — the takeover, by a route nobody watches.
     */
    it('leaves a record the account acquired without any link', async () => {
      await store.upsert(
        makeEntitlement({ sourceKey: 'sub_token', accountId: ACCOUNT, fleetId: FLEET }),
      );
      expect(await store.releaseFleetRecords(FLEET, ACCOUNT)).toBe(0);
      expect((await store.find('stripe' as EntitlementSource, 'sub_token'))?.accountId).toBe(
        ACCOUNT,
      );
    });

    /** Another account's adopted record is not this account's to give away. */
    it('never releases a record adopted by a different account', async () => {
      await store.upsert(makeEntitlement({ sourceKey: 'sub_f', accountId: null, fleetId: FLEET }));
      await store.adoptFleetRecords(FLEET, OTHER_ACCOUNT);
      expect(await store.releaseFleetRecords(FLEET, ACCOUNT)).toBe(0);
      expect((await store.find('stripe' as EntitlementSource, 'sub_f'))?.accountId).toBe(
        OTHER_ACCOUNT,
      );
    });

    it('releases nothing for a fleet with no records', async () => {
      expect(await store.releaseFleetRecords(OTHER_FLEET, ACCOUNT)).toBe(0);
    });
  });

  describe(`FleetLinkStore contract — ${label}`, () => {
    let store: FleetLinkStore;

    beforeEach(async () => {
      store = (await harness.fresh()).links;
    });

    it('returns null for an unlinked fleet', async () => {
      expect(await store.accountFor(FLEET)).toBeNull();
    });

    it('links a fleet to an account', async () => {
      await store.link(FLEET, ACCOUNT);
      expect(await store.accountFor(FLEET)).toBe(ACCOUNT);
    });

    /**
     * First writer wins, and this case is the reason to say so twice.
     *
     * It previously asserted that a relink MOVED the fleet, which is what the
     * unconditional `$set` in `MongoFleetLinkStore.link` actually did — two
     * people paired to one fleet, the ordinary way a fleet grows, and whoever
     * pressed second took it. `recordsForFleet` reads `accountFor`, so the
     * payer kept paying and lost cloud access. `DOS-fleet-account-link` made
     * `link` a claim; this suite runs against memory and a real `mongod`, so it
     * is the check that would have caught the divergence in the first place.
     */
    it('is claimed by the first writer, and a relink does not move it', async () => {
      expect(await store.link(FLEET, ACCOUNT)).toBe('linked');
      // Relinking to the same account rewrites nothing and is not an error.
      expect(await store.link(FLEET, ACCOUNT)).toBe('already-linked');
      // A different account is refused as a value, and changes nothing at all.
      expect(await store.link(FLEET, OTHER_ACCOUNT)).toBe('owned-elsewhere');
      expect(await store.accountFor(FLEET)).toBe(ACCOUNT);
      expect(await store.fleetsForAccount(ACCOUNT)).toEqual([FLEET]);
      expect(await store.fleetsForAccount(OTHER_ACCOUNT)).toEqual([]);
    });

    it('lists every fleet on an account', async () => {
      await store.link(FLEET, ACCOUNT);
      await store.link(OTHER_FLEET, ACCOUNT);
      expect((await store.fleetsForAccount(ACCOUNT)).sort()).toEqual([FLEET, OTHER_FLEET].sort());
    });

    it('returns no fleets for an account with none', async () => {
      expect(await store.fleetsForAccount(OTHER_ACCOUNT)).toEqual([]);
    });

  });

  /**
   * `DOS-admin-fleet-detach` §4 — the rows nothing can decide about.
   *
   * Release inverts adoption by reading `adoptedAt`, and rows written before
   * that field existed have none, so release leaves them behind. The decision
   * was to leave them and report them rather than backfill a guess, and that
   * decision is only implementable because absent and null are DIFFERENT: an
   * absent field can only be a legacy row, while an explicit null is a record
   * that acquired its account from a later Apple notification and is correctly
   * left alone. An adapter that conflated the two would report a non-zero count
   * on healthy data, and the number would stop being read.
   */
  describe(`the undecidable rows — ${label}`, () => {
    let entitlements: EntitlementStore;
    let plantUnstamped: (doc: Omit<EntitlementDoc, 'adoptedAt'>) => Promise<void>;

    beforeEach(async () => {
      const stores = await harness.fresh();
      entitlements = stores.entitlements;
      plantUnstamped = stores.plantUnstamped;
    });

    /**
     * The same row a pre-`adoptedAt` version of this app would have written.
     *
     * Every field named rather than spread-minus-one, so a field added to
     * `EntitlementDoc` fails this compile instead of quietly arriving on a
     * document that is supposed to predate it.
     */
    const legacy = (): Omit<EntitlementDoc, 'adoptedAt'> => {
      const doc = makeEntitlement({
        sourceKey: 'sub_legacy',
        accountId: ACCOUNT,
        fleetId: FLEET,
      });
      return {
        source: doc.source,
        sourceKey: doc.sourceKey,
        accountId: doc.accountId,
        fleetId: doc.fleetId,
        planId: doc.planId,
        currentPeriodEnd: doc.currentPeriodEnd,
        graceUntil: doc.graceUntil,
        revokedAt: doc.revokedAt,
        cancelAtPeriodEnd: doc.cancelAtPeriodEnd,
        sequence: doc.sequence,
        updatedAt: doc.updatedAt,
      };
    };

    it('counts a row written before the stamp existed', async () => {
      await plantUnstamped(legacy());
      expect(await entitlements.countUnstampedRecords(FLEET, ACCOUNT)).toBe(1);
    });

    /** It counts them. It does not move them — that is the whole decision. */
    it('leaves it exactly where it is when the fleet is released', async () => {
      await plantUnstamped(legacy());

      expect(await entitlements.releaseFleetRecords(FLEET, ACCOUNT)).toBe(0);
      const remaining = await entitlements.listForAccount(ACCOUNT);
      expect(remaining.map((row) => row.sourceKey)).toEqual(['sub_legacy']);
      expect(await entitlements.countUnstampedRecords(FLEET, ACCOUNT)).toBe(1);
    });

    /**
     * The row an Apple notification bound to an account it was never adopted
     * into. Correctly left behind by release, and correctly NOT reported as
     * undecided — it was decided.
     */
    it('does not count a record carrying an explicit null stamp', async () => {
      await entitlements.upsert(
        makeEntitlement({ sourceKey: 'sub_apple', accountId: ACCOUNT, fleetId: FLEET, adoptedAt: null }),
      );
      expect(await entitlements.countUnstampedRecords(FLEET, ACCOUNT)).toBe(0);
    });

    it('does not count an adopted record, which release moves anyway', async () => {
      await entitlements.upsert(
        makeEntitlement({ sourceKey: 'sub_bought', accountId: null, fleetId: FLEET }),
      );
      await entitlements.adoptFleetRecords(FLEET, ACCOUNT);

      expect(await entitlements.countUnstampedRecords(FLEET, ACCOUNT)).toBe(0);
      expect(await entitlements.releaseFleetRecords(FLEET, ACCOUNT)).toBe(1);
    });

    it('counts per fleet and per account, never across them', async () => {
      await plantUnstamped(legacy());
      expect(await entitlements.countUnstampedRecords(OTHER_FLEET, ACCOUNT)).toBe(0);
      expect(await entitlements.countUnstampedRecords(FLEET, OTHER_ACCOUNT)).toBe(0);
    });
  });
}
