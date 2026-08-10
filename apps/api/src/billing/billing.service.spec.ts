import { CLOUD_UNAVAILABLE_NOTE, decideDispatch, type Device } from '@dossier/contract';
import { BillingService } from './billing.service';
import type {
  BillingEvent,
  Checkout,
  CheckoutSession,
  PortalSession,
  PortalSessions,
} from './ports';
import {
  MemoryEntitlementStore,
  MemoryFleetLinkStore,
  MemoryFleetTenancyStore,
  MemoryWebhookEventLog,
} from '../persistence/billing.memory.stores';

const NOW = 1_786_233_600_000; // 2026-08-09T00:00:00Z, the contract fixture's clock
const MONTH = 30 * 24 * 60 * 60 * 1000;

class RecordingCheckout implements Checkout {
  readonly calls: { accountId: string; planId: string }[] = [];
  create(input: { accountId: string; planId: string }): Promise<CheckoutSession> {
    this.calls.push({ accountId: input.accountId, planId: input.planId });
    return Promise.resolve({ url: 'https://checkout.stripe.com/c/pay/cs_test' });
  }
}

class RecordingPortal implements PortalSessions {
  readonly calls: { subscriptionId: string; returnUrl: string }[] = [];
  create(input: { subscriptionId: string; returnUrl: string }): Promise<PortalSession> {
    this.calls.push(input);
    return Promise.resolve({ url: 'https://billing.stripe.com/p/session/test' });
  }
}

function appleEvent(over: Partial<BillingEvent> = {}): BillingEvent {
  return {
    source: 'apple',
    eventId: 'ntf-1',
    sequence: NOW,
    sourceKey: '2000000011111111',
    accountId: 'acct_luke',
    planId: 'monthly',
    currentPeriodEnd: NOW + MONTH,
    graceUntil: null,
    revokedAt: null,
    cancelAtPeriodEnd: false,
    ...over,
  };
}

function stripeEvent(over: Partial<BillingEvent> = {}): BillingEvent {
  return appleEvent({ source: 'stripe', eventId: 'evt-1', sourceKey: 'sub_1', ...over });
}

describe('BillingService', () => {
  let billing: BillingService;
  let checkout: RecordingCheckout;
  let tenancies: MemoryFleetTenancyStore;
  let portal: RecordingPortal;

  // Constructed directly against the real in-memory stores, as
  // `ledger.service.spec.ts` does. The properties under test — a redelivered
  // webhook granting one entitlement, a refund sticking, an account failing to
  // adopt another's subscription — are properties of the STORES as much as of
  // the service, and a mocked store would assert only that a method was called.
  beforeEach(() => {
    checkout = new RecordingCheckout();
    portal = new RecordingPortal();
    tenancies = new MemoryFleetTenancyStore();
    billing = new BillingService(
      new MemoryEntitlementStore(),
      new MemoryFleetLinkStore(),
      tenancies,
      new MemoryWebhookEventLog(),
      checkout,
      portal,
    );
  });

  // ── A1 ─────────────────────────────────────────────────────────────────────

  describe('A1 — a purchase at one till is entitlement at the other', () => {
    it('grants a linked fleet cloud access from an App Store purchase alone', async () => {
      await billing.linkFleet('flt_1', 'acct_luke');
      await billing.apply(appleEvent());

      const cloud = await billing.cloudAccessForFleet('flt_1', NOW);
      expect(cloud).toEqual({ available: true, unavailableReason: null });
    });

    it('shows that user their status on the web rather than a purchase button', async () => {
      await billing.apply(appleEvent());
      const view = await billing.viewForAccount('acct_luke', 'web', NOW);

      expect(view.offer.kind).toBe('manage-elsewhere');
      if (view.offer.kind !== 'offer') expect(view.offer.manageAt).toBe('app-store-settings');
      expect(view.chip).toEqual({ text: 'Subscribed · monthly', tone: 'ok' });
    });

    it('entitles every fleet linked to that account, not just the buying one', async () => {
      await billing.linkFleet('flt_office', 'acct_luke');
      await billing.linkFleet('flt_home', 'acct_luke');
      await billing.apply(appleEvent());

      expect((await billing.cloudAccessForFleet('flt_office', NOW)).available).toBe(true);
      expect((await billing.cloudAccessForFleet('flt_home', NOW)).available).toBe(true);
    });
  });

  // ── idempotency and ordering ───────────────────────────────────────────────

  describe('a webhook delivered twice, or late', () => {
    it('applies a redelivered event exactly once', async () => {
      expect((await billing.apply(appleEvent())).kind).toBe('applied');
      expect((await billing.apply(appleEvent())).kind).toBe('duplicate');

      const view = await billing.viewForAccount('acct_luke', 'web', NOW);
      expect(view.reconciliation.alsoActive).toHaveLength(0);
      expect(view.reconciliation.entitlement?.source).toBe('apple');
    });

    it('ignores a delivery older than what is stored', async () => {
      await billing.apply(appleEvent({ eventId: 'ntf-new', sequence: NOW + 2000 }));
      const stale = await billing.apply(
        appleEvent({ eventId: 'ntf-old', sequence: NOW + 1000, planId: 'annual' }),
      );

      expect(stale.kind).toBe('stale');
      const view = await billing.viewForAccount('acct_luke', 'web', NOW);
      expect(view.reconciliation.entitlement?.planId).toBe('monthly');
    });

    /**
     * The ordering bug worth a test of its own: a renewal that was emitted
     * before the refund but arrives after it must not restore access.
     */
    it('does not let a late renewal undo a refund', async () => {
      await billing.apply(appleEvent({ eventId: 'ntf-buy', sequence: NOW }));
      await billing.apply(
        appleEvent({ eventId: 'ntf-refund', sequence: NOW + 2000, revokedAt: NOW + 2000 }),
      );
      await billing.apply(appleEvent({ eventId: 'ntf-renew', sequence: NOW + 1000 }));

      const cloud = await billing.cloudAccessForFleet('flt_1', NOW + 3000);
      expect(cloud.available).toBe(false);
    });
  });

  // ── A4 ─────────────────────────────────────────────────────────────────────

  describe('A4 — refunds revoke', () => {
    it('removes access the moment a refund lands, inside a paid period', async () => {
      await billing.linkFleet('flt_1', 'acct_luke');
      await billing.apply(appleEvent());
      expect((await billing.cloudAccessForFleet('flt_1', NOW)).available).toBe(true);

      await billing.apply(
        appleEvent({ eventId: 'ntf-refund', sequence: NOW + 1000, revokedAt: NOW + 1000 }),
      );

      const cloud = await billing.cloudAccessForFleet('flt_1', NOW + 2000);
      expect(cloud).toEqual({ available: false, unavailableReason: CLOUD_UNAVAILABLE_NOTE });
    });

    /**
     * Apple reuses `originalTransactionId` across a resubscription, so "once
     * revoked always revoked" would refuse cloud runs to someone who has just
     * paid again.
     */
    it('lets the same subscription id come back after a refund', async () => {
      await billing.linkFleet('flt_1', 'acct_luke');
      await billing.apply(appleEvent());
      await billing.apply(
        appleEvent({ eventId: 'ntf-refund', sequence: NOW + 1000, revokedAt: NOW + 1000 }),
      );
      await billing.apply(
        appleEvent({
          eventId: 'ntf-resub',
          sequence: NOW + 2000,
          currentPeriodEnd: NOW + 2 * MONTH,
        }),
      );

      expect((await billing.cloudAccessForFleet('flt_1', NOW + 3000)).available).toBe(true);
    });
  });

  // ── A3 ─────────────────────────────────────────────────────────────────────

  describe('A3 — a lapsed subscription degrades to the free tier', () => {
    const mac: Device = {
      id: 'dev_aaaaaaaaaaaaaaaa',
      kind: 'mac',
      name: 'Loft MacBook Pro',
      pairedAt: NOW - MONTH,
      lastSeenAt: NOW - 1000,
      keyCount: 4,
      signedInRunners: 3,
      runningCount: 0,
      isSelf: false,
    };

    it('states the reason rather than leaving the cloud row blank', async () => {
      await billing.linkFleet('flt_1', 'acct_luke');
      await billing.apply(appleEvent({ currentPeriodEnd: NOW - MONTH }));

      const cloud = await billing.cloudAccessForFleet('flt_1', NOW);
      expect(cloud.available).toBe(false);
      expect(cloud.unavailableReason).toBe(CLOUD_UNAVAILABLE_NOTE);
    });

    /**
     * The regression this feature could most plausibly cause. Pairing to your
     * own Mac is free for ever, so the device branch of `decideDispatch` takes
     * no entitlement input at all — and if anyone ever threads one in, this
     * fails.
     */
    it('still dispatches to the user own Mac while unentitled', async () => {
      await billing.linkFleet('flt_1', 'acct_luke');
      await billing.apply(appleEvent({ currentPeriodEnd: NOW - MONTH }));
      const cloud = await billing.cloudAccessForFleet('flt_1', NOW);

      const toMac = decideDispatch({
        targetId: mac.id,
        devices: [mac],
        cloud: { ...cloud, costBand: { lowUsd: 1, highUsd: 3 } },
        now: NOW,
        detail: () => 'idle',
      });
      expect(toMac.ok).toBe(true);

      const toCloud = decideDispatch({
        targetId: 'cloud',
        devices: [mac],
        cloud: { ...cloud, costBand: { lowUsd: 1, highUsd: 3 } },
        now: NOW,
        detail: () => 'idle',
      });
      expect(toCloud.ok).toBe(false);
    });
  });

  // ── binding and adoption ───────────────────────────────────────────────────

  describe('a purchase made before there is an account', () => {
    it('entitles the fleet that made it, immediately', async () => {
      await billing.apply(appleEvent({ accountId: null }));
      await billing.bindToFleet('apple', '2000000011111111', 'flt_phone');

      expect((await billing.cloudAccessForFleet('flt_phone', NOW)).available).toBe(true);
    });

    it('is adopted by the account when that fleet is linked', async () => {
      await billing.apply(appleEvent({ accountId: null }));
      await billing.bindToFleet('apple', '2000000011111111', 'flt_phone');

      const outcome = await billing.linkFleet('flt_phone', 'acct_luke');
      expect(outcome).toEqual({ kind: 'linked', adopted: 1 });

      const view = await billing.viewForAccount('acct_luke', 'web', NOW);
      expect(view.reconciliation.entitlement?.source).toBe('apple');
    });

    /**
     * This test used to assert only that the RECORD did not move, and passed
     * while the link underneath it did. `MongoFleetLinkStore.link` was an
     * unconditional `$set`, so the second account took the fleet, the first
     * account's subscription stayed its own, and `recordsForFleet` — which reads
     * `accountFor(fleetId)` — stopped finding it. The payer kept paying and lost
     * cloud. Both halves are asserted now.
     */
    it('is never re-bound to a second account, and neither is the fleet', async () => {
      await billing.apply(appleEvent({ accountId: null }));
      await billing.bindToFleet('apple', '2000000011111111', 'flt_phone');
      await billing.linkFleet('flt_phone', 'acct_luke');

      const outcome = await billing.linkFleet('flt_phone', 'acct_attacker');
      expect(outcome).toEqual({ kind: 'owned-elsewhere' });

      const stolen = await billing.viewForAccount('acct_attacker', 'web', NOW);
      expect(stolen.reconciliation.entitlement).toBeNull();

      // The half that used to be missed: the payer's fleet still reaches the
      // subscription the payer bought for it.
      expect((await billing.cloudAccessForFleet('flt_phone', NOW)).available).toBe(true);
      expect(await billing.linkStateFor('flt_phone', 'acct_luke')).toBe('linked');
      expect(await billing.linkStateFor('flt_phone', 'acct_attacker')).toBe('owned-elsewhere');
    });

    it('counts an adopted record once, not twice', async () => {
      await billing.apply(appleEvent({ accountId: null }));
      await billing.bindToFleet('apple', '2000000011111111', 'flt_phone');
      await billing.linkFleet('flt_phone', 'acct_luke');

      const view = await billing.viewForFleet('flt_phone', 'app-store', NOW);
      // A phantom `alsoActive` would tell a user they are paying twice.
      expect(view.reconciliation.alsoActive).toHaveLength(0);
    });

    it('keeps an account once a record has found one', async () => {
      await billing.apply(appleEvent());
      // Apple omits `appAccountToken` from some notification types; treating
      // that as "unbind" would strip a paying user's access.
      await billing.apply(appleEvent({ eventId: 'ntf-2', sequence: NOW + 1000, accountId: null }));

      const view = await billing.viewForAccount('acct_luke', 'web', NOW);
      expect(view.reconciliation.entitlement).not.toBeNull();
    });
  });

  // ── A2, at the endpoint rather than the button ─────────────────────────────

  describe('A2 — never sold the same entitlement twice', () => {
    it('refuses to start a checkout for someone already subscribed on the web', async () => {
      await billing.apply(stripeEvent());
      const result = await billing.startCheckout({
        accountId: 'acct_luke',
        planId: 'annual',
        returnUrl: 'https://app.dossier.test/pricing',
        now: NOW,
      });

      expect(result.ok).toBe(false);
      expect(checkout.calls).toHaveLength(0);
    });

    /**
     * The one that matters: the button is gone on the web when the purchase was
     * made on the App Store, but a POST does not need the button.
     */
    it('refuses to start a checkout for someone subscribed on the App Store', async () => {
      await billing.apply(appleEvent());
      const result = await billing.startCheckout({
        accountId: 'acct_luke',
        planId: 'monthly',
        returnUrl: 'https://app.dossier.test/pricing',
        now: NOW,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('App Store');
      expect(checkout.calls).toHaveLength(0);
    });

    it('starts one for a lapsed subscriber', async () => {
      await billing.apply(stripeEvent({ currentPeriodEnd: NOW - MONTH }));
      const result = await billing.startCheckout({
        accountId: 'acct_luke',
        planId: 'monthly',
        returnUrl: 'https://app.dossier.test/pricing',
        now: NOW,
      });

      expect(result.ok).toBe(true);
      expect(checkout.calls).toEqual([{ accountId: 'acct_luke', planId: 'monthly' }]);
    });
  });

  // ── managing what was already bought ───────────────────────────────────────

  describe('the billing portal', () => {
    it('opens the portal on the subscription actually stored, not one the caller named', async () => {
      await billing.apply(stripeEvent());
      const result = await billing.startPortal({
        accountId: 'acct_luke',
        returnUrl: 'https://app.dossier.test/pricing',
        now: NOW,
      });

      expect(result.ok).toBe(true);
      if (result.ok) expect(result.url).toContain('billing.stripe.com');
      expect(portal.calls).toEqual([
        { subscriptionId: 'sub_1', returnUrl: 'https://app.dossier.test/pricing' },
      ]);
    });

    it('refuses for an account with nothing to manage, as a refusal rather than an error', async () => {
      const result = await billing.startPortal({
        accountId: 'acct_nobody',
        returnUrl: 'https://app.dossier.test/pricing',
        now: NOW,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('no subscription');
      expect(portal.calls).toHaveLength(0);
    });

    it('refuses an App Store subscription and says where it lives instead', async () => {
      // Stripe's portal cannot cancel an Apple subscription, so opening it would
      // show the customer a portal with none of their money in it.
      await billing.apply(appleEvent());
      const result = await billing.startPortal({
        accountId: 'acct_luke',
        returnUrl: 'https://app.dossier.test/pricing',
        now: NOW,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('App Store');
      expect(portal.calls).toHaveLength(0);
    });

    it('refuses once the subscription has lapsed, on the same clock the offer uses', async () => {
      await billing.apply(stripeEvent({ currentPeriodEnd: NOW - MONTH }));
      const result = await billing.startPortal({
        accountId: 'acct_luke',
        returnUrl: 'https://app.dossier.test/pricing',
        now: NOW,
      });

      expect(result.ok).toBe(false);
      expect(portal.calls).toHaveLength(0);
    });

    it('opens the longest-running subscription when an account holds two', async () => {
      // The one `reconcile` picked, matched the way it picks: by access-until.
      await billing.apply(stripeEvent({ eventId: 'evt-old', sourceKey: 'sub_old' }));
      await billing.apply(
        stripeEvent({
          eventId: 'evt-new',
          sourceKey: 'sub_new',
          planId: 'annual',
          currentPeriodEnd: NOW + 12 * MONTH,
        }),
      );

      const result = await billing.startPortal({
        accountId: 'acct_luke',
        returnUrl: 'https://app.dossier.test/pricing',
        now: NOW,
      });

      expect(result.ok).toBe(true);
      expect(portal.calls[0]?.subscriptionId).toBe('sub_new');
    });
  });

  // ── both tills at once ─────────────────────────────────────────────────────

  it('reports the second subscription rather than hiding money someone is paying', async () => {
    await billing.apply(appleEvent());
    await billing.apply(stripeEvent({ planId: 'annual', currentPeriodEnd: NOW + 12 * MONTH }));

    const view = await billing.viewForAccount('acct_luke', 'web', NOW);
    expect(view.reconciliation.entitlement?.source).toBe('stripe');
    expect(view.reconciliation.alsoActive.map((held) => held.source)).toEqual(['apple']);
  });

  it('answers the free tier for a fleet nobody has linked or bought for', async () => {
    const cloud = await billing.cloudAccessForFleet('flt_stranger', NOW);
    expect(cloud).toEqual({ available: false, unavailableReason: CLOUD_UNAVAILABLE_NOTE });
  });

  // ── the account ↔ fleet link ───────────────────────────────────────────────

  describe('linking a fleet to an account', () => {
    it('attaches a fleet nobody holds (A1)', async () => {
      expect(await billing.linkStateFor('flt_1', 'acct_luke')).toBe('unlinked');

      expect(await billing.linkFleet('flt_1', 'acct_luke')).toEqual({ kind: 'linked', adopted: 0 });

      expect(await billing.linkStateFor('flt_1', 'acct_luke')).toBe('linked');
    });

    it('is idempotent, and says which press did it (A2)', async () => {
      expect(await billing.linkFleet('flt_1', 'acct_luke')).toEqual({ kind: 'linked', adopted: 0 });
      expect(await billing.linkFleet('flt_1', 'acct_luke')).toEqual({
        kind: 'already-linked',
        adopted: 0,
      });
      expect(await billing.linkFleet('flt_1', 'acct_luke')).toEqual({
        kind: 'already-linked',
        adopted: 0,
      });
      expect(await billing.linkStateFor('flt_1', 'acct_luke')).toBe('linked');
    });

    /**
     * The ordinary way to reach this is not an attack: two people paired to one
     * fleet, the second one signing into their own account. The rule is the same
     * either way — a fleet belongs to one account, and the first one wins.
     */
    it('refuses a fleet another account already holds (A3)', async () => {
      await billing.linkFleet('flt_shared', 'acct_first');

      expect(await billing.linkFleet('flt_shared', 'acct_second')).toEqual({
        kind: 'owned-elsewhere',
      });
      expect(await billing.linkStateFor('flt_shared', 'acct_first')).toBe('linked');
      expect(await billing.linkStateFor('flt_shared', 'acct_second')).toBe('owned-elsewhere');
    });

    it('adopts nothing on a refusal', async () => {
      await billing.apply(appleEvent({ accountId: null }));
      await billing.bindToFleet('apple', '2000000011111111', 'flt_shared');
      await billing.linkFleet('flt_shared', 'acct_first');

      const refused = await billing.linkFleet('flt_shared', 'acct_second');
      expect(refused).toEqual({ kind: 'owned-elsewhere' });
      // The refused account has no record and no view of one.
      expect((await billing.viewForAccount('acct_second', 'web', NOW)).reconciliation.entitlement)
        .toBeNull();
    });

    /**
     * Reading must not attach. A page that rendered itself into a link would
     * make the refusal above unreachable by making every first look a claim.
     */
    it('reads the state without writing one', async () => {
      expect(await billing.linkStateFor('flt_untouched', 'acct_luke')).toBe('unlinked');
      expect(await billing.linkStateFor('flt_untouched', 'acct_luke')).toBe('unlinked');
      expect(await billing.linkFleet('flt_untouched', 'acct_luke')).toEqual({
        kind: 'linked',
        adopted: 0,
      });
    });

    it('lets one account hold several fleets', async () => {
      await billing.linkFleet('flt_office', 'acct_luke');
      await billing.linkFleet('flt_home', 'acct_luke');
      expect(await billing.linkStateFor('flt_office', 'acct_luke')).toBe('linked');
      expect(await billing.linkStateFor('flt_home', 'acct_luke')).toBe('linked');
    });
  });

  describe('releasing a fleet from an account', () => {
    it('lets the holder detach, and the fleet goes back to unlinked (B1)', async () => {
      await billing.linkFleet('flt_1', 'acct_luke');

      expect(await billing.releaseFleet('flt_1', 'acct_luke')).toEqual({
        kind: 'released',
        restored: 0,
      });

      expect(await billing.linkStateFor('flt_1', 'acct_luke')).toBe('unlinked');
    });

    /**
     * The half that carries the security. A release the claimant can press is
     * the takeover `link` refuses, reached in two steps instead of one.
     */
    it('refuses a fleet the caller does not hold, and changes nothing (B2)', async () => {
      await billing.linkFleet('flt_shared', 'acct_first');

      expect(await billing.releaseFleet('flt_shared', 'acct_second')).toEqual({
        kind: 'owned-elsewhere',
      });

      expect(await billing.linkStateFor('flt_shared', 'acct_first')).toBe('linked');
      expect(await billing.linkStateFor('flt_shared', 'acct_second')).toBe('owned-elsewhere');
    });

    /** A second press is 'there is nothing to detach', not an error (B3). */
    it('reports not-linked for a fleet nobody holds (B3)', async () => {
      expect(await billing.releaseFleet('flt_untouched', 'acct_luke')).toEqual({
        kind: 'not-linked',
      });

      await billing.linkFleet('flt_untouched', 'acct_luke');
      await billing.releaseFleet('flt_untouched', 'acct_luke');
      expect(await billing.releaseFleet('flt_untouched', 'acct_luke')).toEqual({
        kind: 'not-linked',
      });
    });

    /**
     * The case the whole decision in spec §4 turns on, end to end.
     *
     * A purchase made on a machine before its fleet had any account is adopted
     * when somebody attaches the fleet. If release left it behind, attaching
     * would be an irreversible capture of that purchase — and the machines it
     * was bought for would lose cloud for good while the till kept billing.
     */
    it('gives an adopted subscription back to the machines (B4)', async () => {
      await billing.apply(appleEvent({ accountId: null }));
      await billing.bindToFleet('apple', '2000000011111111', 'flt_office');

      // Attaching adopts it: the fleet's entitlement now comes via the account.
      expect(await billing.linkFleet('flt_office', 'acct_luke')).toEqual({
        kind: 'linked',
        adopted: 1,
      });

      expect(await billing.releaseFleet('flt_office', 'acct_luke')).toEqual({
        kind: 'released',
        restored: 1,
      });

      // The machines can read it again without any account at all.
      expect(
        (await billing.viewForFleet('flt_office', 'app-store', NOW)).reconciliation.entitlement,
      ).not.toBeNull();
      // And the account that detached is no longer entitled by it.
      expect(
        (await billing.viewForAccount('acct_luke', 'web', NOW)).reconciliation.entitlement,
      ).toBeNull();
    });

    /**
     * The stamp doing its job. This record carries the same fleet and the same
     * account as an adopted one, but it acquired the account from Apple's own
     * `appAccountToken` rather than from any link. Releasing it would hand that
     * person's subscription to whoever attaches the fleet next.
     */
    it('leaves a subscription the account acquired without a link (B5)', async () => {
      await billing.apply(appleEvent({ accountId: 'acct_luke' }));
      await billing.linkFleet('flt_office', 'acct_luke');

      expect(await billing.releaseFleet('flt_office', 'acct_luke')).toEqual({
        kind: 'released',
        restored: 0,
      });

      expect(
        (await billing.viewForAccount('acct_luke', 'web', NOW)).reconciliation.entitlement,
      ).not.toBeNull();
    });

    /**
     * `linkedAt` records the FIRST attachment, so a relink after a release has
     * to be a new one. Observable through the port as a `linked` rather than an
     * `already-linked`, and as a different account being able to take it.
     */
    it('makes a relink a new attachment (B6)', async () => {
      await billing.linkFleet('flt_1', 'acct_first');
      await billing.releaseFleet('flt_1', 'acct_first');

      expect(await billing.linkFleet('flt_1', 'acct_second')).toEqual({
        kind: 'linked',
        adopted: 0,
      });
      expect(await billing.linkStateFor('flt_1', 'acct_first')).toBe('owned-elsewhere');
    });

    /** Releasing one fleet leaves the account's other fleets alone. */
    it('detaches only the fleet it was asked about', async () => {
      await billing.linkFleet('flt_office', 'acct_luke');
      await billing.linkFleet('flt_home', 'acct_luke');

      await billing.releaseFleet('flt_office', 'acct_luke');

      expect(await billing.linkStateFor('flt_office', 'acct_luke')).toBe('unlinked');
      expect(await billing.linkStateFor('flt_home', 'acct_luke')).toBe('linked');
    });

    /**
     * Every ended tenancy is recorded, including the ones nobody was forced out
     * of. A history that held only staff detaches would say a fleet had never
     * been held before, of a fleet two accounts had attached and let go — a
     * partial record that looks complete is worse than none.
     */
    it('records the tenancy the holder ended, naming no actor (D8)', async () => {
      await billing.linkFleet('flt_office', 'acct_luke');
      await billing.releaseFleet('flt_office', 'acct_luke');

      const [row] = await tenancies.forFleet('flt_office', 10);
      expect(row).toMatchObject({
        fleetId: 'flt_office',
        accountId: 'acct_luke',
        endedBy: 'holder',
        // The holder is the account this row already names, and one fact
        // written twice is how two fields end up disagreeing.
        actor: null,
      });
      expect(row?.releasedAt).toBeGreaterThanOrEqual(row?.linkedAt ?? 0);
    });

    it('writes no tenancy for a release that was refused', async () => {
      await billing.linkFleet('flt_shared', 'acct_first');
      await billing.releaseFleet('flt_shared', 'acct_second');

      expect(await tenancies.forFleet('flt_shared', 10)).toEqual([]);
    });
  });

  /**
   * `DOS-admin-fleet-detach` — the detach a user cannot do for themselves.
   *
   * Same writer, different authorisation. These cases are the reason the
   * authorisation is an argument to `release` rather than a second delete
   * somewhere else: everything below observes the SAME consequences the holder
   * path produces — the link gone, the adopted records back, a tenancy recorded
   * — reached by a caller who cannot prove they hold anything.
   */
  describe('the forced detach', () => {
    const ADMIN = 'ops@example.com';

    it('detaches a fleet from an account that is not asking (D1)', async () => {
      await billing.linkFleet('flt_office', 'acct_gone');

      expect(await billing.detachFleet('flt_office', ADMIN)).toEqual({
        kind: 'detached',
        formerAccountId: 'acct_gone',
        restored: 0,
        stranded: 0,
      });
      expect(await billing.linkStateFor('flt_office', 'acct_gone')).toBe('unlinked');
    });

    /** The whole point: the stranded user can now attach the machines. */
    it('frees the fleet for its rightful owner to attach', async () => {
      await billing.linkFleet('flt_office', 'acct_gone');
      await billing.detachFleet('flt_office', ADMIN);

      expect(await billing.linkFleet('flt_office', 'acct_new')).toEqual({
        kind: 'linked',
        adopted: 0,
      });
    });

    it('gives an adopted subscription back to the machines (D6)', async () => {
      await billing.apply(appleEvent({ accountId: null }));
      await billing.bindToFleet('apple', '2000000011111111', 'flt_office');
      await billing.linkFleet('flt_office', 'acct_gone');

      expect(await billing.detachFleet('flt_office', ADMIN)).toEqual({
        kind: 'detached',
        formerAccountId: 'acct_gone',
        restored: 1,
        stranded: 0,
      });
      expect(
        (await billing.viewForFleet('flt_office', 'app-store', NOW)).reconciliation.entitlement,
      ).not.toBeNull();
    });

    /**
     * The stamp does the same job for staff as for the holder. This record
     * carries the fleet and the account but was never adopted — it acquired the
     * account from Apple's own token — and a detach that moved it would hand one
     * person's subscription to whoever attaches the fleet next.
     */
    it('leaves a subscription the account acquired without a link (D7)', async () => {
      await billing.apply(appleEvent({ accountId: 'acct_gone' }));
      await billing.linkFleet('flt_office', 'acct_gone');

      expect(await billing.detachFleet('flt_office', ADMIN)).toEqual({
        kind: 'detached',
        formerAccountId: 'acct_gone',
        restored: 0,
        stranded: 0,
      });
      expect(
        (await billing.viewForAccount('acct_gone', 'web', NOW)).reconciliation.entitlement,
      ).not.toBeNull();
    });

    /** A second press is 'there was nothing to detach', not an error (D5). */
    it('reports not-linked for a fleet nobody holds, and writes nothing', async () => {
      expect(await billing.detachFleet('flt_nobody', ADMIN)).toEqual({ kind: 'not-linked' });
      expect(await tenancies.forFleet('flt_nobody', 10)).toEqual([]);

      await billing.linkFleet('flt_office', 'acct_gone');
      await billing.detachFleet('flt_office', ADMIN);
      expect(await billing.detachFleet('flt_office', ADMIN)).toEqual({ kind: 'not-linked' });
    });

    it('records the tenancy, naming the admin who ended it (D8)', async () => {
      await billing.linkFleet('flt_office', 'acct_gone');
      await billing.detachFleet('flt_office', ADMIN);

      expect(await tenancies.forFleet('flt_office', 10)).toEqual([
        {
          fleetId: 'flt_office',
          accountId: 'acct_gone',
          linkedAt: expect.any(Number) as number,
          releasedAt: expect.any(Number) as number,
          endedBy: 'admin',
          actor: ADMIN,
        },
      ]);
    });

    /**
     * The history reads from the account side too, which is the side a support
     * email usually arrives on.
     */
    it('is readable from the account that lost the fleet', async () => {
      await billing.linkFleet('flt_office', 'acct_gone');
      await billing.detachFleet('flt_office', ADMIN);

      const rows = await tenancies.forAccount('acct_gone', 10);
      expect(rows.map((row) => row.fleetId)).toEqual(['flt_office']);
    });

    it('detaches only the fleet it was asked about', async () => {
      await billing.linkFleet('flt_office', 'acct_gone');
      await billing.linkFleet('flt_home', 'acct_gone');

      await billing.detachFleet('flt_office', ADMIN);

      expect(await billing.linkStateFor('flt_office', 'acct_gone')).toBe('unlinked');
      expect(await billing.linkStateFor('flt_home', 'acct_gone')).toBe('linked');
    });

    /**
     * The user-facing path is untouched by any of this: a claimant still cannot
     * take a fleet by releasing it first, which is the property the whole
     * feature is arranged around (D2, D3).
     */
    it('does not give a claimant a way in', async () => {
      await billing.linkFleet('flt_office', 'acct_first');

      expect(await billing.releaseFleet('flt_office', 'acct_second')).toEqual({
        kind: 'owned-elsewhere',
      });
      expect(await billing.linkStateFor('flt_office', 'acct_first')).toBe('linked');
    });
  });
});
