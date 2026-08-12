import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import type { AppleWebhooks, BillingEvent, StripeWebhooks } from './ports';
import {
  MemoryEntitlementStore,
  MemoryFleetLinkStore,
  MemoryFleetTenancyStore,
  MemoryWebhookEventLog,
} from '../persistence/billing.memory.stores';

/**
 * Redeeming a transaction the phone submitted — the grant half of this item.
 *
 * The verification half is `billing.apple-chain.spec.ts`. By the time anything
 * here runs, a `BillingEvent` already exists, and that is the design rather than
 * a convenience: the only function that produces one is the one that checked a
 * signature, so an unverified body has no type to become. These cases are about
 * what happens *after* that — who the subscription binds to, and what a
 * resubmission does.
 *
 * Constructed against the real in-memory stores, as `billing.service.spec.ts`
 * does. Granting once across two deliveries is a property of the idempotency log
 * as much as of the service; a mocked store would assert only that a method was
 * called.
 */

const NOW = 1_786_233_600_000;
const MONTH = 30 * 24 * 60 * 60 * 1000;

function transaction(over: Partial<BillingEvent> = {}): BillingEvent {
  return {
    source: 'apple',
    // A client submission is keyed by the transaction's own id, where a
    // notification is keyed by its delivery uuid.
    eventId: 'txn_100000000001',
    sequence: NOW,
    sourceKey: 'orig_500000000009',
    accountId: null,
    planId: 'monthly',
    currentPeriodEnd: NOW + MONTH,
    graceUntil: null,
    revokedAt: null,
    cancelAtPeriodEnd: false,
    ...over,
  };
}

function serviceWith(): { billing: BillingService; entitlements: MemoryEntitlementStore } {
  const entitlements = new MemoryEntitlementStore();
  const billing = new BillingService(
    entitlements,
    new MemoryFleetLinkStore(),
    new MemoryFleetTenancyStore(),
    new MemoryWebhookEventLog(),
    { create: () => Promise.resolve({ url: 'https://checkout.stripe.com/c/pay/cs_test' }) },
    {
      create: () => {
        throw new Error('the billing portal is not part of these cases');
      },
    },
  );
  return { billing, entitlements };
}

describe('BillingService.redeemAppleTransaction — the grant', () => {
  it('entitles the submitting fleet from a transaction alone', async () => {
    const { billing } = serviceWith();

    const outcome = await billing.redeemAppleTransaction(transaction(), 'flt_1', NOW);

    expect(outcome.kind).toBe('redeemed');
    expect((await billing.cloudAccessForFleet('flt_1', NOW)).available).toBe(true);
  });

  /**
   * The property the whole recovery path rests on.
   *
   * The client leaves the StoreKit transaction unfinished until this call
   * succeeds, so Apple redelivers it after a dropped connection or a kill. If a
   * resubmission granted a second time, or refused, the one recoverable failure
   * would become a permanent one.
   */
  it('grants once when the same transaction is submitted twice', async () => {
    const { billing, entitlements } = serviceWith();

    const first = await billing.redeemAppleTransaction(transaction(), 'flt_1', NOW);
    const second = await billing.redeemAppleTransaction(transaction(), 'flt_1', NOW);

    expect(first.kind).toBe('redeemed');
    expect(second.kind).toBe('redeemed');
    expect(second.view.chip).toEqual(first.view.chip);
    // One record, not two. The idempotency claim is keyed on the transaction's
    // own id, so the second delivery finds the event already applied.
    expect(await entitlements.listForFleet('flt_1')).toHaveLength(1);
  });

  /** A stale redelivery must not roll a later state back to an earlier one. */
  it('does not let an older delivery overwrite a newer one', async () => {
    const { billing } = serviceWith();
    const renewed = transaction({
      eventId: 'txn_100000000002',
      sequence: NOW + 1000,
      currentPeriodEnd: NOW + 2 * MONTH,
    });

    await billing.redeemAppleTransaction(renewed, 'flt_1', NOW);
    const stale = await billing.redeemAppleTransaction(transaction(), 'flt_1', NOW);

    expect(stale.kind).toBe('redeemed');
    expect((await billing.cloudAccessForFleet('flt_1', NOW + MONTH + 1000)).available).toBe(true);
  });

  /**
   * The reply is the server's own reconciled view, which is what keeps the
   * one-entitlement invariant structural: the paywall re-renders from this,
   * and a caller the server considers entitled is given no plan list to draw.
   */
  it('answers with a view that offers nothing further to buy', async () => {
    const { billing } = serviceWith();

    const outcome = await billing.redeemAppleTransaction(transaction(), 'flt_1', NOW);

    expect(outcome.view.offer.kind).not.toBe('offer');
    expect(outcome.view.chip.tone).toBe('ok');
  });
});

describe('BillingService.redeemAppleTransaction — who it binds to', () => {
  /** Apple's own token wins: it was set by us at purchase time and echoed back. */
  it('binds to the account named by the signed document when it carries one', async () => {
    const { billing } = serviceWith();

    await billing.redeemAppleTransaction(transaction({ accountId: 'acct_luke' }), 'flt_1', NOW);

    const view = await billing.viewForAccount('acct_luke', 'web', NOW);
    expect(view.chip).toEqual({ text: 'Subscribed · monthly', tone: 'ok' });
  });

  /** No token, and the buying fleet already belongs to somebody: the account claims it. */
  it('claims an untokened purchase for the account holding the buying fleet', async () => {
    const { billing } = serviceWith();
    await billing.linkFleet('flt_1', 'acct_luke');

    const outcome = await billing.redeemAppleTransaction(transaction(), 'flt_1', NOW);

    expect(outcome.kind).toBe('redeemed');
    const view = await billing.viewForAccount('acct_luke', 'web', NOW);
    expect(view.chip.tone).toBe('ok');
  });

  /**
   * First fleet wins. Not really an attack scenario so much as a family: one
   * Apple ID across two device sets, each relaunch quietly taking cloud access
   * back from the other.
   */
  it('refuses to move a subscription to a second, unrelated fleet', async () => {
    const { billing } = serviceWith();
    await billing.redeemAppleTransaction(transaction(), 'flt_first', NOW);

    const outcome = await billing.redeemAppleTransaction(transaction(), 'flt_second', NOW);

    expect(outcome.kind).toBe('held-elsewhere');
    expect((await billing.cloudAccessForFleet('flt_second', NOW)).available).toBe(false);
    // And the fleet that bought it keeps it.
    expect((await billing.cloudAccessForFleet('flt_first', NOW)).available).toBe(true);
  });

  /**
   * The escape hatch that makes first-fleet-wins survivable, and the reason the
   * refusal above is not a dead end.
   *
   * `adoptFleetRecords` only ever reaches the linked fleet's own records, so
   * somebody who never signed in and then lost the phone that made the purchase
   * could otherwise never move it. Signing in on the replacement adopts the
   * replacement's records — and the old record is not one of them.
   */
  it('lets an authenticated account claim a purchase stranded on a lost fleet', async () => {
    const { billing } = serviceWith();
    await billing.redeemAppleTransaction(transaction(), 'flt_lost', NOW);

    // The replacement phone, signed in, presenting Apple's signature for it.
    await billing.linkFleet('flt_new', 'acct_luke');
    const outcome = await billing.redeemAppleTransaction(transaction(), 'flt_new', NOW);

    expect(outcome.kind).toBe('redeemed');
    expect((await billing.cloudAccessForFleet('flt_new', NOW)).available).toBe(true);
  });

  /** A record another account already owns is never taken. */
  it('refuses to move a subscription off the account that owns it', async () => {
    const { billing } = serviceWith();
    await billing.redeemAppleTransaction(transaction({ accountId: 'acct_first' }), 'flt_1', NOW);

    await billing.linkFleet('flt_2', 'acct_second');
    const outcome = await billing.redeemAppleTransaction(transaction(), 'flt_2', NOW);

    expect(outcome.kind).toBe('held-elsewhere');
    expect((await billing.cloudAccessForFleet('flt_2', NOW)).available).toBe(false);
  });
});

describe('BillingController — POST billing/apple/transaction', () => {
  const verifierReturning = (event: BillingEvent | null): AppleWebhooks =>
    ({
      verifyAndParse: () => {
        throw new Error('the notification path is not part of these cases');
      },
      verifyTransaction: () => Promise.resolve(event),
    }) as unknown as AppleWebhooks;

  const stripeNeverCalled = {
    verifyAndParse: () => {
      throw new Error('the Stripe verifier is not part of these cases');
    },
  } as unknown as StripeWebhooks;

  function controllerWith(apple: AppleWebhooks): BillingController {
    const { billing } = serviceWith();
    return new BillingController(billing, stripeNeverCalled, apple);
  }

  const caller = { deviceId: 'dev_1', fleetId: 'flt_1' };

  it('grants and answers with the reconciled view', async () => {
    const controller = controllerWith(verifierReturning(transaction()));

    const view = await controller.redeemAppleTransaction(caller as never, {
      signedTransaction: 'a.b.c',
    });

    expect(view.chip.tone).toBe('ok');
    expect(view.heldElsewhere).toBe(false);
  });

  /**
   * The subscription is real and another device set holds it. A 200 saying so,
   * because the screen has words for this — "sign in to move it" — and a 4xx
   * would push the client into an error path that has none of them.
   */
  it('reports a subscription held by another fleet without failing the call', async () => {
    const { billing } = serviceWith();
    await billing.redeemAppleTransaction(transaction(), 'flt_other', NOW);
    const controller = new BillingController(
      billing,
      stripeNeverCalled,
      verifierReturning(transaction()),
    );

    const view = await controller.redeemAppleTransaction(caller as never, {
      signedTransaction: 'a.b.c',
    });

    expect(view.heldElsewhere).toBe(true);
  });

  /** Verified, and for a product we do not sell. Not an error; not a grant either. */
  it('answers with the fleet standing when the product is not one of ours', async () => {
    const controller = controllerWith(verifierReturning(null));

    const view = await controller.redeemAppleTransaction(caller as never, {
      signedTransaction: 'a.b.c',
    });

    expect(view.heldElsewhere).toBe(false);
    expect(view.offer.kind).toBe('offer');
  });

  /** The guard is what proves a paired device; this is the belt to its braces. */
  it('refuses a caller with no device credential', async () => {
    const controller = controllerWith(verifierReturning(transaction()));

    await expect(
      controller.redeemAppleTransaction(null, { signedTransaction: 'a.b.c' }),
    ).rejects.toThrow(/device credential is required/);
  });
});
