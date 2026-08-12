import type { FleetLinkStore, FleetReleaseAuthorisation } from '../billing/ports';

/**
 * One suite, two adapters — the account ↔ fleet link.
 *
 * The same reasoning `run.stores.contract.ts` records, and here it has a
 * reproduction behind it rather than a hazard. `MongoFleetLinkStore.link` was an
 * unconditional `$set` while the memory store's `Map.set` was too, so both
 * agreed — and both were wrong in the way that matters: a second account paired
 * to the same fleet took it, and the first account kept paying for cloud its own
 * machines no longer reached. `billing.service.spec.ts` drove only the memory
 * store, so nothing in this repo could have caught a divergence either.
 *
 * So the cases live here once and execute twice: hermetically against memory,
 * and against a real `mongod` in `fleet-link.stores.mongo.spec.ts`. Each case is
 * one a plausible adapter gets wrong — an upsert that sets rather than inserts,
 * a `linkedAt` that moves on a repeat press, and a refusal that reports itself
 * as a success.
 */

export type LinkHarness = {
  /** Yields an empty store. Called before every case, so none sees another's rows. */
  fresh: () => Promise<FleetLinkStore>;
};

const ALICE = 'acct_alice';
const BOB = 'acct_bob';
const FLEET = 'flt_loft';

/** The ordinary authorisation: the account claims to be the one holding it. */
const heldBy = (accountId: string): FleetReleaseAuthorisation => ({ kind: 'holder', accountId });
/** The forced detach. No account id, because it is not claiming to be one. */
const asAdmin: FleetReleaseAuthorisation = { kind: 'admin' };

export function describeFleetLinkStoreContract(label: string, harness: LinkHarness): void {
  describe(`the fleet link store (${label})`, () => {
    let links: FleetLinkStore;

    beforeEach(async () => {
      links = await harness.fresh();
    });

    it('reports no account for a fleet nobody has claimed', async () => {
      expect(await links.accountFor(FLEET)).toBeNull();
    });

    it('claims an unheld fleet', async () => {
      expect(await links.link(FLEET, ALICE)).toBe('linked');
      expect(await links.accountFor(FLEET)).toBe(ALICE);
    });

    it('is idempotent for the account that holds it', async () => {
      await links.link(FLEET, ALICE);
      expect(await links.link(FLEET, ALICE)).toBe('already-linked');
      expect(await links.link(FLEET, ALICE)).toBe('already-linked');
      expect(await links.accountFor(FLEET)).toBe(ALICE);
    });

    /** The whole point of the change. First writer wins. */
    it('refuses a fleet another account holds, and does not move it', async () => {
      await links.link(FLEET, ALICE);
      expect(await links.link(FLEET, BOB)).toBe('owned-elsewhere');
      expect(await links.accountFor(FLEET)).toBe(ALICE);
    });

    it('still refuses after the loser tries repeatedly', async () => {
      await links.link(FLEET, ALICE);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        expect(await links.link(FLEET, BOB)).toBe('owned-elsewhere');
      }
      expect(await links.accountFor(FLEET)).toBe(ALICE);
      expect(await links.fleetsForAccount(BOB)).toEqual([]);
    });

    it('lets one account hold several fleets', async () => {
      await links.link('flt_loft', ALICE);
      await links.link('flt_studio', ALICE);
      expect([...(await links.fleetsForAccount(ALICE))].sort()).toEqual(['flt_loft', 'flt_studio']);
    });

    it('keeps two accounts apart', async () => {
      await links.link('flt_loft', ALICE);
      await links.link('flt_studio', BOB);
      expect(await links.fleetsForAccount(ALICE)).toEqual(['flt_loft']);
      expect(await links.fleetsForAccount(BOB)).toEqual(['flt_studio']);
    });

    /**
     * Concurrency, as far as a single process can pose it: ten simultaneous
     * claims by different accounts must produce exactly one winner. An adapter
     * that reads-then-writes passes the sequential cases above and fails this
     * one, which is why it is here rather than left to the sequential pair.
     */
    it('produces exactly one winner when several accounts claim at once', async () => {
      const accounts = Array.from({ length: 10 }, (_, index) => `acct_${index}`);
      const claims = await Promise.all(accounts.map((account) => links.link(FLEET, account)));

      expect(claims.filter((claim) => claim === 'linked')).toHaveLength(1);
      expect(claims.filter((claim) => claim === 'owned-elsewhere')).toHaveLength(9);

      const holder = await links.accountFor(FLEET);
      expect(accounts).toContain(holder);
      // And the winner is the one the calls agreed on, not merely someone.
      expect(claims[accounts.indexOf(holder as string)]).toBe('linked');
    });

    /**
     * `DOS-fleet-unlink` — the way back out, and the asymmetry that makes it
     * safe.
     *
     * The claimant's refusal is the load-bearing half. An adapter that deleted
     * the row without putting the caller's account id in the FILTER passes every
     * case above and fails this one: releasing somebody else's fleet and then
     * linking it is the take-anybody's-fleet behaviour reached in two steps, and
     * `recordsForFleet` reads `accountFor`, so the payer would keep paying and
     * lose cloud exactly as before.
     */
    it('lets the holder release, and refuses the claimant', async () => {
      await links.link(FLEET, ALICE);

      expect(await links.release(FLEET, heldBy(BOB))).toEqual({ claim: 'owned-elsewhere' });
      expect(await links.accountFor(FLEET)).toBe(ALICE);
      expect(await links.fleetsForAccount(BOB)).toEqual([]);

      expect((await links.release(FLEET, heldBy(ALICE))).claim).toBe('released');
      expect(await links.accountFor(FLEET)).toBeNull();
      expect(await links.fleetsForAccount(ALICE)).toEqual([]);
    });

    /** A second press is 'there is nothing to detach', which is not an error. */
    it('reports not-linked rather than failing on a fleet nobody holds', async () => {
      expect(await links.release(FLEET, heldBy(ALICE))).toEqual({ claim: 'not-linked' });

      await links.link(FLEET, ALICE);
      expect((await links.release(FLEET, heldBy(ALICE))).claim).toBe('released');
      expect(await links.release(FLEET, heldBy(ALICE))).toEqual({ claim: 'not-linked' });
    });

    /**
     * `DOS-admin-fleet-detach` — the same delete, a different authorisation.
     *
     * The case the feature exists for: the holder is unreachable, so nobody who
     * could pass `heldBy` is available. An adapter that put the account id in
     * the filter unconditionally passes every case above and fails this one,
     * which is the whole reason the authorisation is an argument rather than a
     * second method somewhere else.
     */
    it('lets staff detach a fleet held by an account that is not asking', async () => {
      await links.link(FLEET, ALICE);

      expect(await links.release(FLEET, asAdmin)).toEqual({
        claim: 'released',
        accountId: ALICE,
        linkedAt: expect.any(Number) as number,
      });
      expect(await links.accountFor(FLEET)).toBeNull();
      expect(await links.fleetsForAccount(ALICE)).toEqual([]);
    });

    /**
     * The former holder comes back from the DELETE, not from a read beside it.
     *
     * That is what lets the caller move the right records back and record the
     * right tenancy without a second round trip to race against — and the
     * `linkedAt` it carries is the one the deleted row held, which is where the
     * tenancy's start date comes from.
     */
    it('returns the tenancy it just ended', async () => {
      await links.link(FLEET, ALICE);
      const before = await links.release(FLEET, asAdmin);
      if (before.claim !== 'released') throw new Error('the fleet was not released');

      await links.link(FLEET, BOB);
      const after = await links.release(FLEET, heldBy(BOB));
      if (after.claim !== 'released') throw new Error('the fleet was not released');

      expect(before.accountId).toBe(ALICE);
      expect(after.accountId).toBe(BOB);
      // A relink is a NEW attachment, so the second tenancy cannot have started
      // before the first one ended.
      expect(after.linkedAt).toBeGreaterThanOrEqual(before.linkedAt);
    });

    /**
     * There is no refusal for staff to receive, so an empty delete can only mean
     * there was nothing there. An adapter that reported `owned-elsewhere` to an
     * admin would be describing a claimant's refusal to somebody who is not
     * claiming.
     */
    it('never refuses staff — an unheld fleet is simply not linked', async () => {
      expect(await links.release(FLEET, asAdmin)).toEqual({ claim: 'not-linked' });

      await links.link(FLEET, ALICE);
      expect((await links.release(FLEET, asAdmin)).claim).toBe('released');
      expect(await links.release(FLEET, asAdmin)).toEqual({ claim: 'not-linked' });
    });

    /** Staff detaching frees the fleet for its rightful owner to attach. */
    it('leaves a detached fleet claimable by anyone', async () => {
      await links.link(FLEET, ALICE);
      await links.release(FLEET, asAdmin);

      expect(await links.link(FLEET, BOB)).toBe('linked');
      expect(await links.accountFor(FLEET)).toBe(BOB);
    });

    it('detaches only the fleet it was asked about', async () => {
      await links.link('flt_loft', ALICE);
      await links.link('flt_studio', ALICE);

      expect((await links.release('flt_loft', asAdmin)).claim).toBe('released');
      expect(await links.fleetsForAccount(ALICE)).toEqual(['flt_studio']);
    });

    /**
     * The row is DELETED, not emptied, and this is the case that proves it.
     *
     * `link` claims with `$setOnInsert`, which writes only on insert — so an
     * adapter that kept the row and nulled its `accountId` would leave the fleet
     * permanently unclaimable, and the `{fleetId}` unique index would keep a
     * second row out. A relink returning `linked` rather than `already-linked`,
     * by a DIFFERENT account, is what a surviving row could never produce. It is
     * also `linkedAt`'s stated meaning: a new attachment, not a restored one.
     */
    it('makes a relink a new attachment, claimable by anyone', async () => {
      await links.link(FLEET, ALICE);
      await links.release(FLEET, heldBy(ALICE));

      expect(await links.link(FLEET, BOB)).toBe('linked');
      expect(await links.accountFor(FLEET)).toBe(BOB);
      // And the account that let it go is now the one refused.
      expect(await links.link(FLEET, ALICE)).toBe('owned-elsewhere');
    });

    it('releases only the fleet it was asked about', async () => {
      await links.link('flt_loft', ALICE);
      await links.link('flt_studio', ALICE);

      expect((await links.release('flt_loft', heldBy(ALICE))).claim).toBe('released');

      expect(await links.accountFor('flt_loft')).toBeNull();
      expect(await links.fleetsForAccount(ALICE)).toEqual(['flt_studio']);
    });

    /**
     * Concurrency on the release side: ten simultaneous detaches by the holder
     * must produce exactly one `released`, for the same reason ten simultaneous
     * claims produce exactly one `linked`. An adapter that read-then-deleted
     * would report several.
     */
    it('releases exactly once when the holder presses several times at once', async () => {
      await links.link(FLEET, ALICE);

      const results = await Promise.all(
        Array.from({ length: 10 }, () => links.release(FLEET, heldBy(ALICE))),
      );

      expect(results.filter((result) => result.claim === 'released')).toHaveLength(1);
      expect(results.filter((result) => result.claim === 'not-linked')).toHaveLength(9);
      expect(await links.accountFor(FLEET)).toBeNull();
    });

    /**
     * `DOS-fleet-link-surface` — the tenancy IN PROGRESS, read from the live row.
     *
     * `release` already returns the `linkedAt` of the row it deleted, which is
     * where an ENDED tenancy's start date comes from. These cases are the other
     * side: reading the start of a tenancy that has not ended, for the two
     * surfaces that state when the current holder took the fleet.
     */
    it('has no holder for a fleet nobody has claimed', async () => {
      expect(await links.holderOf(FLEET)).toBeNull();
    });

    it('names the holder and when the tenancy began', async () => {
      await links.link(FLEET, ALICE);

      expect(await links.holderOf(FLEET)).toEqual({
        accountId: ALICE,
        linkedAt: expect.any(Number) as number,
      });
    });

    /**
     * The two reads answer from ONE row, which is why `accountFor` is derived
     * from `holderOf` in both adapters. An adapter that issued its own query for
     * each would pass every case above and could still disagree with itself
     * about who holds a fleet — and this row is what decides who pays for cloud.
     */
    it('agrees with the narrow read, in both directions', async () => {
      expect(await links.accountFor(FLEET)).toBeNull();
      expect(await links.holderOf(FLEET)).toBeNull();

      await links.link(FLEET, ALICE);
      const holder = await links.holderOf(FLEET);
      expect(holder?.accountId).toBe(await links.accountFor(FLEET));
    });

    /** `linkedAt` records the FIRST attachment, so a repeat press cannot move it. */
    it('does not move the start date on a repeat press', async () => {
      await links.link(FLEET, ALICE);
      const first = await links.holderOf(FLEET);

      expect(await links.link(FLEET, ALICE)).toBe('already-linked');
      expect(await links.link(FLEET, ALICE)).toBe('already-linked');
      expect(await links.holderOf(FLEET)).toEqual(first);
    });

    /** A refused claimant does not become the holder, nor restamp the incumbent. */
    it('is unmoved by a refused claim', async () => {
      await links.link(FLEET, ALICE);
      const before = await links.holderOf(FLEET);

      expect(await links.link(FLEET, BOB)).toBe('owned-elsewhere');
      expect(await links.holderOf(FLEET)).toEqual(before);
    });

    /**
     * There is no released holder to read, because a release DELETES the row.
     * That is the property that keeps this read from ever answering about a
     * tenancy that ended — `FleetTenancyStore` holds those, and a
     * `FleetLinkHolder` has no `releasedAt` for one to be poured into.
     */
    it('has nothing to report once the tenancy has ended', async () => {
      await links.link(FLEET, ALICE);
      await links.release(FLEET, heldBy(ALICE));
      expect(await links.holderOf(FLEET)).toBeNull();

      await links.link(FLEET, ALICE);
      await links.release(FLEET, asAdmin);
      expect(await links.holderOf(FLEET)).toBeNull();
    });

    /**
     * A relink is a new attachment, read from the LIVE side. The equivalent case
     * above proves it from the two deleted rows `release` hands back; this one
     * proves the live read reports the second tenancy's start rather than the
     * first's, which is what the surfaces render.
     */
    it('reports the new start after a relink, not the old one', async () => {
      await links.link(FLEET, ALICE);
      const ended = await links.release(FLEET, asAdmin);
      if (ended.claim !== 'released') throw new Error('the fleet was not released');

      await links.link(FLEET, BOB);
      const holder = await links.holderOf(FLEET);

      expect(holder?.accountId).toBe(BOB);
      expect(holder?.linkedAt).toBeGreaterThanOrEqual(ended.linkedAt);
    });

    it('reads the holder of the fleet it was asked about', async () => {
      await links.link('flt_loft', ALICE);
      await links.link('flt_studio', BOB);

      expect((await links.holderOf('flt_loft'))?.accountId).toBe(ALICE);
      expect((await links.holderOf('flt_studio'))?.accountId).toBe(BOB);
    });
  });
}
