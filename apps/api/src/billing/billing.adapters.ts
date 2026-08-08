import { Injectable, Logger } from '@nestjs/common';
import type { CloudEntitlement, Entitlements } from '../pairing/ports';
import { SuspensionService } from '../admin/suspension.service';
import type { Checkout, CheckoutSession } from './ports';
import { BillingService } from './billing.service';
import { PLAN_IDS, planDescriptor, type PlanId } from '@dossier/contract';

/**
 * The real `Entitlements`, replacing `PersistenceModule`'s `NoEntitlements`.
 *
 * Deliberately thin. `DevicesService` renders the fleet's cloud row and the
 * dispatch guard's refusal from this port and knows nothing about tills, plans
 * or webhooks; keeping the adapter this thin is what preserves that, and it is
 * why the port's signature did not have to change when billing arrived.
 *
 * **This is where a suspension is enforced, and it is the only such place.**
 * `ENTITLEMENTS` is bound to this class and nothing else, so every cloud
 * decision in the product — the fleet row, the dispatch refusal,
 * `CreditsService`'s gate — reads through this method. Enforcing the hold in
 * the three consumers instead would be three chances to add a fourth and
 * forget. `SuspensionService.foldFleet` uses the contract's `applySuspension`,
 * the same call `AdminService` makes for the console, so what an admin sees and
 * what a dispatch does cannot disagree.
 *
 * A suspension is folded into the ANSWER and changes no entitlement record. A
 * suspended subscriber is still a subscriber: the row is intact, the till knows
 * nothing about it, and reinstating restores access with no re-purchase.
 */
@Injectable()
export class StoredEntitlements implements Entitlements {
  constructor(
    private readonly billing: BillingService,
    private readonly suspensions: SuspensionService,
  ) {}

  async forFleet(fleetId: string): Promise<CloudEntitlement> {
    const cloud = await this.billing.cloudAccessForFleet(fleetId, Date.now());
    return this.suspensions.foldFleet(fleetId, cloud);
  }
}

/**
 * Stripe Checkout, over the REST API rather than the SDK.
 *
 * No new dependency, and therefore no `pnpm-lock.yaml` change on a branch that
 * has to rebase onto a shared integration branch — the merge hazard this fleet
 * has already hit once. The call is one form POST; the SDK would add a package
 * to save four lines of `URLSearchParams`.
 *
 * Two things it is careful about:
 *
 * **The plan's price id comes from configuration, never from the caller.** A
 * caller-supplied price is a caller-supplied amount.
 *
 * **`returnUrl` is checked against an allowlist of origins.** A well-formed URL
 * is still an open redirect, and an after-payment redirect is the worst place to
 * have one (CP §4 A01).
 */
@Injectable()
export class StripeCheckout implements Checkout {
  private readonly logger = new Logger(StripeCheckout.name);

  async create(input: {
    accountId: string;
    planId: PlanId;
    returnUrl: string;
  }): Promise<CheckoutSession> {
    const secret = process.env.STRIPE_SECRET_KEY;
    const priceId = priceIdFor(input.planId);
    if (secret === undefined || priceId === undefined) {
      throw new Error(`Stripe is not configured for the ${input.planId} plan`);
    }
    const returnUrl = assertAllowedReturnUrl(input.returnUrl);

    const form = new URLSearchParams({
      mode: 'subscription',
      'line_items[0][price]': priceId,
      'line_items[0][quantity]': '1',
      success_url: `${returnUrl}?checkout=done`,
      cancel_url: `${returnUrl}?checkout=cancelled`,
      // Both are echoed back on every subscription webhook. They are the entire
      // mechanism tying a web purchase to an account and a tier, which is why
      // the verifier refuses a subscription that arrives without them.
      client_reference_id: input.accountId,
      'subscription_data[metadata][accountId]': input.accountId,
      'subscription_data[metadata][planId]': input.planId,
    });

    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form,
      // CP §6.12: every outbound server-to-server fetch sets an explicit
      // timeout, so a hung Stripe cannot stall the request.
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      // The status, not the body: a Stripe error body echoes the request, which
      // on this endpoint carries the account id (CP §4 A09).
      this.logger.error(`Stripe checkout failed with ${response.status}`);
      throw new Error('Could not start checkout');
    }

    const parsed: unknown = await response.json();
    const url = readSessionUrl(parsed);
    if (url === null) throw new Error('Stripe returned no checkout URL');
    return { url };
  }
}

function priceIdFor(planId: PlanId): string | undefined {
  // `STRIPE_PRICE_MONTHLY` and siblings. Derived from the plan id so a new tier
  // cannot be half-configured under a name nobody reads.
  const value = process.env[`STRIPE_PRICE_${planId.toUpperCase()}`];
  return value === undefined || value.length === 0 ? undefined : value;
}

/** Every plan has a configured price, or the misconfiguration is visible at boot. */
export function unconfiguredPlans(): PlanId[] {
  return PLAN_IDS.filter((id) => priceIdFor(id) === undefined).map((id) => planDescriptor(id).id);
}

export function assertAllowedReturnUrl(candidate: string): string {
  const allowed = (process.env.BILLING_RETURN_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('returnUrl is not a URL');
  }
  if (!allowed.includes(parsed.origin)) {
    throw new Error('returnUrl is not an allowed origin');
  }
  // Rebuilt from its parts rather than echoed: the allowlist decides the origin
  // and the query is discarded, so nothing the caller appended survives into a
  // redirect target.
  return `${parsed.origin}${parsed.pathname}`;
}

function readSessionUrl(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const url = (body as { url?: unknown }).url;
  return typeof url === 'string' && url.startsWith('https://') ? url : null;
}
