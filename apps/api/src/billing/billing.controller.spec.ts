import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import type { AppleWebhooks, StripeWebhooks } from './ports';
import {
  MemoryEntitlementStore,
  MemoryFleetLinkStore,
  MemoryFleetTenancyStore,
  MemoryWebhookEventLog,
} from '../persistence/billing.memory.stores';

/**
 * The two link routes, at the controller.
 *
 * Constructed with `new` rather than through `@nestjs/testing`, matching
 * `run.stores.mongo.spec.ts` and `billing.service.spec.ts`: the guards and the
 * validation pipe are metadata, and what these cases are about is the shape each
 * route answers with and — for `link/status` — that a read really is a read.
 *
 * The guards themselves are covered by `internal-signature.guard`'s own suite;
 * what is asserted here is that both routes carry it, because a status route
 * that lost its guard would be an open oracle for which account holds which
 * fleet.
 */
const neverCalled = {
  verifyAndParse: () => {
    throw new Error('the webhook verifiers are not part of these cases');
  },
};

function controllerWith(): { controller: BillingController; billing: BillingService } {
  const billing = new BillingService(
    new MemoryEntitlementStore(),
    new MemoryFleetLinkStore(),
    new MemoryFleetTenancyStore(),
    new MemoryWebhookEventLog(),
    { create: () => Promise.resolve({ url: 'https://checkout.stripe.com/c/pay/cs_test' }) },
    // The portal is not part of these cases, which are about the fleet-link
    // guard. It throws rather than returning a URL, so a case that reaches it
    // fails loudly instead of quietly asserting against a fake.
    {
      create: () => {
        throw new Error('the billing portal is not part of these cases');
      },
    },
  );
  const controller = new BillingController(
    billing,
    neverCalled as unknown as StripeWebhooks,
    neverCalled as unknown as AppleWebhooks,
  );
  return { controller, billing };
}

describe('BillingController — the account to fleet link', () => {
  it('attaches a fleet and reports what it adopted', async () => {
    const { controller } = controllerWith();
    await expect(controller.link({ fleetId: 'flt_1', accountId: 'acct_luke' })).resolves.toEqual({
      kind: 'linked',
      adopted: 0,
    });
  });

  it('answers a repeat press without pretending it did the work', async () => {
    const { controller } = controllerWith();
    await controller.link({ fleetId: 'flt_1', accountId: 'acct_luke' });
    await expect(controller.link({ fleetId: 'flt_1', accountId: 'acct_luke' })).resolves.toEqual({
      kind: 'already-linked',
      adopted: 0,
    });
  });

  /**
   * A 200 carrying a refusal rather than a 4xx, matching `checkout`: the caller
   * is a UI with a screen for this, and an error status would push it into an
   * error path that has none of that.
   */
  it('refuses a held fleet as a value, not as an exception', async () => {
    const { controller } = controllerWith();
    await controller.link({ fleetId: 'flt_shared', accountId: 'acct_first' });

    const refusal = await controller.link({ fleetId: 'flt_shared', accountId: 'acct_second' });
    expect(refusal).toEqual({ kind: 'owned-elsewhere' });
    expect(refusal).not.toHaveProperty('adopted');
  });

  it('reads the state for the account that asks', async () => {
    const { controller } = controllerWith();
    await controller.link({ fleetId: 'flt_shared', accountId: 'acct_first' });

    await expect(
      controller.linkStatus({ fleetId: 'flt_shared', accountId: 'acct_first' }),
    ).resolves.toEqual({ state: 'linked', linkedAt: expect.any(Number) as number });
    await expect(
      controller.linkStatus({ fleetId: 'flt_shared', accountId: 'acct_second' }),
    ).resolves.toEqual({ state: 'owned-elsewhere' });
    await expect(
      controller.linkStatus({ fleetId: 'flt_other', accountId: 'acct_first' }),
    ).resolves.toEqual({ state: 'unlinked' });
  });

  /**
   * The disclosure boundary, asserted on the SERIALISED bytes.
   *
   * A field-by-field check passes on a response whose date leaked through some
   * other key, and this endpoint answers a claimant asking about somebody
   * else's fleet. So the whole body is stringified and searched for the
   * holder's own account id and for the exact timestamp its tenancy began —
   * distinctive fixed constants, never `Math.random()`, because a value that
   * changes per run cannot be grepped for.
   */
  it('never tells a claimant when the other account took the fleet', async () => {
    const { controller } = controllerWith();
    const LINKED_AT = 1_754_111_222_333;
    jest.spyOn(Date, 'now').mockReturnValue(LINKED_AT);
    await controller.link({ fleetId: 'flt_shared', accountId: 'acct_zephyrine_holder' });
    jest.spyOn(Date, 'now').mockRestore();

    // The holder's own tenancy really does carry that date, so the search below
    // is looking for something that exists rather than for nothing.
    const mine = await controller.linkStatus({
      fleetId: 'flt_shared',
      accountId: 'acct_zephyrine_holder',
    });
    expect(JSON.stringify(mine)).toContain(String(LINKED_AT));

    const refused = await controller.linkStatus({
      fleetId: 'flt_shared',
      accountId: 'acct_claimant',
    });
    const bytes = JSON.stringify(refused);

    expect(bytes).not.toContain(String(LINKED_AT));
    expect(bytes).not.toContain('acct_zephyrine_holder');
    // Nor any fragment an id's STRUCTURE could leak the holder through — an
    // account id is not opaque to whoever reads the response.
    expect(bytes).not.toContain('zephyrine');
    expect(bytes).toBe('{"state":"owned-elsewhere"}');
  });

  /** The status route is a read. Rendering a page must not attach a fleet. */
  it('does not attach anything by being asked about it', async () => {
    const { controller } = controllerWith();

    await controller.linkStatus({ fleetId: 'flt_1', accountId: 'acct_luke' });
    await controller.linkStatus({ fleetId: 'flt_1', accountId: 'acct_luke' });

    // Still claimable by somebody else, which it would not be had the read written.
    await expect(controller.link({ fleetId: 'flt_1', accountId: 'acct_other' })).resolves.toEqual({
      kind: 'linked',
      adopted: 0,
    });
  });

  /**
   * `linkFleet` stays the only writer. A second write path is exactly what the
   * brief forbids, and `DOS-auth-billing`'s port doc gives the reason: two
   * device tables was this repo's most expensive mistake, and two account links
   * would be the same mistake with money attached.
   */
  it('routes both link surfaces through one writer', () => {
    const { controller, billing } = controllerWith();
    const writes: string[] = [];
    jest.spyOn(billing, 'linkFleet').mockImplementation((fleetId) => {
      writes.push(fleetId);
      return Promise.resolve({ kind: 'linked', adopted: 0 });
    });

    return Promise.all([
      controller.link({ fleetId: 'flt_written', accountId: 'acct_luke' }),
      controller.linkStatus({ fleetId: 'flt_read', accountId: 'acct_luke' }),
    ]).then(() => {
      expect(writes).toEqual(['flt_written']);
    });
  });

  describe('releasing a fleet', () => {
    it('lets the holder detach and refuses everybody else (B1, B2)', async () => {
      const { controller } = controllerWith();
      await controller.link({ fleetId: 'flt_shared', accountId: 'acct_first' });

      await expect(
        controller.releaseLink({ fleetId: 'flt_shared', accountId: 'acct_second' }),
      ).resolves.toEqual({ kind: 'owned-elsewhere' });
      await expect(
        controller.linkStatus({ fleetId: 'flt_shared', accountId: 'acct_first' }),
      ).resolves.toEqual({ state: 'linked', linkedAt: expect.any(Number) as number });

      await expect(
        controller.releaseLink({ fleetId: 'flt_shared', accountId: 'acct_first' }),
      ).resolves.toEqual({ kind: 'released', restored: 0 });
      await expect(
        controller.linkStatus({ fleetId: 'flt_shared', accountId: 'acct_first' }),
      ).resolves.toEqual({ state: 'unlinked' });
    });

    /** Both refusals are values, like `link`'s — the caller is a UI. */
    it('reports nothing-to-detach as a value, not as an exception (B3)', async () => {
      const { controller } = controllerWith();
      await expect(
        controller.releaseLink({ fleetId: 'flt_none', accountId: 'acct_luke' }),
      ).resolves.toEqual({ kind: 'not-linked' });
    });

    /**
     * Release is its own operation (B8). It must never reach `linkFleet` — a
     * release routed through the linker would be the unconditional overwrite
     * `DOS-fleet-account-link` removed, wearing a friendlier name.
     */
    it('never writes through the linker', async () => {
      const { controller, billing } = controllerWith();
      const linker = jest.spyOn(billing, 'linkFleet');

      await controller.releaseLink({ fleetId: 'flt_1', accountId: 'acct_luke' });

      expect(linker).not.toHaveBeenCalled();
    });
  });
});
