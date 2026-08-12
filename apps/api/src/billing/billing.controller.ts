import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Logger,
  Post,
  RawBody,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import type {
  BillingPlatform,
  FleetLinkOutcome,
  FleetLinkStanding,
  FleetReleaseOutcome,
} from '@dossier/contract';
import {
  CallerDevice,
  DeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { InternalSignatureGuard } from '../auth/internal-signature.guard';
import { BillingService, type EntitlementView } from './billing.service';
import { WebhookVerificationError } from './billing.webhooks';
import { APPLE_WEBHOOKS, STRIPE_WEBHOOKS, type AppleWebhooks, type StripeWebhooks } from './ports';
import { LinkFleetDto, RedeemAppleTransactionDto, StartCheckoutDto, StartPortalDto } from './dto/billing.dto';

/**
 * Billing, over the wire. Three callers, three different proofs.
 *
 * - The **tills** prove themselves with their own signatures, over raw bytes.
 * - The **web app** proves itself with the internal billing secret, because it
 *   is the only thing that knows which account a session belongs to.
 * - A **device** proves itself with its pairing credential and may read only its
 *   own fleet's entitlement — the fleet id comes from the credential and never
 *   from the request (CP §4 A01).
 *
 * Webhook routes answer 200 to anything they verified, including events they do
 * not act on. A 4xx on an event we simply do not care about teaches the provider
 * to retry it for a day.
 */
@Controller('v1/billing')
export class BillingController {
  private readonly logger = new Logger(BillingController.name);

  constructor(
    private readonly billing: BillingService,
    @Inject(STRIPE_WEBHOOKS) private readonly stripe: StripeWebhooks,
    @Inject(APPLE_WEBHOOKS) private readonly apple: AppleWebhooks,
  ) {}

  /**
   * A provider retrying a burst after an outage is normal and must not be
   * throttled into a longer outage; the idempotency log is what actually bounds
   * the work a burst can do.
   */
  @Post('webhooks/stripe')
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async stripeWebhook(
    @RawBody() raw: Buffer | undefined,
    @Req() request: Request,
  ): Promise<{ ok: true; outcome: string }> {
    const signature = request.headers['stripe-signature'];
    const event = this.verified(() =>
      this.stripe.verifyAndParse(raw ?? Buffer.from(''), typeof signature === 'string' ? signature : undefined),
    );
    if (event === null) return { ok: true, outcome: 'ignored' };
    const result = await this.billing.apply(event);
    return { ok: true, outcome: result.kind };
  }

  @Post('webhooks/apple')
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async appleWebhook(@RawBody() raw: Buffer | undefined): Promise<{ ok: true; outcome: string }> {
    const event = await this.verifiedAsync(() => this.apple.verifyAndParse(raw ?? Buffer.from('')));
    if (event === null) return { ok: true, outcome: 'ignored' };
    const result = await this.billing.apply(event);
    return { ok: true, outcome: result.kind };
  }

  /** What this device's fleet is entitled to. Read-only, and its own only. */
  @Get('entitlement')
  @UseGuards(DeviceCredentialGuard)
  async entitlement(@CallerDevice() caller: DeviceIdentity | null): Promise<EntitlementView> {
    if (caller === null) throw new UnauthorizedException('A device credential is required');
    return this.billing.viewForFleet(caller.fleetId, 'app-store', Date.now());
  }

  /**
   * Redeem a transaction the phone just bought at the App Store.
   *
   * **This endpoint is the reason the device never grants anything.** The phone
   * hands over the document Apple signed; the plan, the expiry, the account and
   * the environment are all read out of that signature here. Nothing in the
   * request body names any of them — the body has exactly one field, and a
   * second one naming an account would be an IDOR carrying a valid Apple
   * signature (CP §4 A01, the same rule `entitlement` follows for the fleet id).
   *
   * The reply is the reconciled view, identical in shape to `GET entitlement`,
   * so the paywall re-renders from the server's own answer rather than from what
   * it believes it bought. `heldElsewhere` is the one extra bit: the
   * subscription is real but another device set holds it, which signing in
   * resolves, and the screen needs to say so rather than show a dead end.
   *
   * **A duplicate and a stale delivery are both 200s**, and that is load-bearing
   * rather than lax. The client leaves the StoreKit transaction unfinished until
   * this call succeeds, so Apple redelivers it after a dropped connection or a
   * kill; an endpoint that 409'd on the resubmission would convert the one
   * recoverable failure into a permanent one. Only a failed *verification* is a
   * 400.
   *
   * Throttled harder than the webhooks: this path does real asymmetric work on
   * behalf of an unattended caller, where a till's burst is a retry after an
   * outage that the idempotency log already bounds.
   */
  @Post('apple/transaction')
  @UseGuards(DeviceCredentialGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async redeemAppleTransaction(
    @CallerDevice() caller: DeviceIdentity | null,
    @Body() body: RedeemAppleTransactionDto,
  ): Promise<EntitlementView & { heldElsewhere: boolean }> {
    if (caller === null) throw new UnauthorizedException('A device credential is required');

    const event = await this.verifiedAsync(() => this.apple.verifyTransaction(body.signedTransaction));
    if (event === null) {
      // Verified, and for a product we do not sell. Nothing to grant, and
      // nothing wrong either — answer with where the fleet actually stands.
      const view = await this.billing.viewForFleet(caller.fleetId, 'app-store', Date.now());
      return { ...view, heldElsewhere: false };
    }

    const outcome = await this.billing.redeemAppleTransaction(event, caller.fleetId, Date.now());
    return { ...outcome.view, heldElsewhere: outcome.kind === 'held-elsewhere' };
  }

  /**
   * Attach a fleet to an account.
   *
   * The caller is `apps/web`, which is the only thing that knows which account a
   * session belongs to — and which resolves the fleet id from the browser's
   * device credential rather than from anything the browser typed. Both ids
   * arrive proven; this endpoint's own job is that a fleet already held by
   * somebody else is refused rather than moved.
   *
   * A refusal is a 200 carrying `kind: 'owned-elsewhere'`, matching `checkout`:
   * the caller is a UI with a screen for it, and a 4xx would push it into an
   * error path that has none of that.
   */
  @Post('link')
  @UseGuards(InternalSignatureGuard)
  async link(@Body() body: LinkFleetDto): Promise<FleetLinkOutcome> {
    return this.billing.linkFleet(body.fleetId, body.accountId);
  }

  /**
   * Where a fleet stands, without attaching it.
   *
   * A POST for a read, because the guard signs the request BODY: a GET signs the
   * empty string, which is one static signature that authorises every fleet
   * equally. `POST /v1/dispatch/preflight` is the same shape for the same
   * reason. It cannot write — `linkFleet` remains the only writer, which is the
   * "exactly one link endpoint" the brief asks for.
   *
   * Throttled although it sits behind a shared secret: a leaked secret should
   * not also be an unlimited-rate oracle for which account holds which fleet.
   *
   * It answers a **standing** rather than a bare state — the same three cases
   * with, on the one case entitled to it, the date the caller's own tenancy
   * began. `state` is the union's discriminant, so a reader parsing only that
   * field reads this exactly as it read `{ state }`. `owned-elsewhere` gains
   * nothing: `standingOf` has no field to put a date in there, which is what
   * keeps this endpoint from becoming an oracle for *when* a stranger claimed a
   * fleet as well as for whether they did.
   */
  @Post('link/status')
  @UseGuards(InternalSignatureGuard)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async linkStatus(@Body() body: LinkFleetDto): Promise<FleetLinkStanding> {
    return this.billing.standingFor(body.fleetId, body.accountId);
  }

  /**
   * Detach a fleet from the account that holds it.
   *
   * The mirror of `link`, and the asymmetry between them is the security: the
   * incumbent may release, the claimant may not take. Both ids arrive proven,
   * exactly as they do for `link` — the caller is `apps/web`, the session gives
   * the account and the browser's device credential gives the fleet — and the
   * store puts the account id in its delete FILTER, so a caller who does not
   * hold the fleet cannot detach it however the body is written.
   *
   * A refusal is a 200 carrying its `kind`, matching `link` and `checkout`: the
   * caller is a UI with a screen for it, and a 4xx would push it into an error
   * path that has none of that. `not-linked` is not an error at all — it is what
   * a second press of the button means.
   *
   * Throttled although it sits behind a shared secret, and more tightly than the
   * status read: this one writes, and a leaked secret should not also be an
   * unlimited detach hammer.
   */
  @Post('link/release')
  @UseGuards(InternalSignatureGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async releaseLink(@Body() body: LinkFleetDto): Promise<FleetReleaseOutcome> {
    return this.billing.releaseFleet(body.fleetId, body.accountId);
  }

  /**
   * Start a web purchase.
   *
   * A refusal is a 200 carrying `ok: false`, matching `POST /v1/runs`: the
   * caller is a UI that has a screen for "you are already subscribed", and an
   * error status would push it into an error path that has none of that.
   */
  @Post('checkout')
  @UseGuards(InternalSignatureGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async checkout(
    @Body() body: StartCheckoutDto,
  ): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
    return this.billing.startCheckout({
      accountId: body.accountId,
      planId: body.planId,
      returnUrl: body.returnUrl,
      now: Date.now(),
    });
  }

  /**
   * Open the billing portal for a subscription bought on the web.
   *
   * Same guard, same throttle and same refusal shape as `checkout` — and the
   * same reason for each. A refusal is a 200 with `ok: false` because "you have
   * nothing to manage" and "yours is an App Store subscription" are both states
   * the pricing page draws.
   */
  @Post('portal')
  @UseGuards(InternalSignatureGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async portal(
    @Body() body: StartPortalDto,
  ): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
    return this.billing.startPortal({
      accountId: body.accountId,
      returnUrl: body.returnUrl,
      now: Date.now(),
    });
  }

  /**
   * A failed verification is a 400 and is logged WITHOUT the body.
   *
   * CP §4 A09: never log a full request body on a payment endpoint. The message
   * says which check failed, which is the actionable part; the payload is the
   * part that carries the customer's identifiers.
   */
  private verified<T>(run: () => T): T {
    try {
      return run();
    } catch (error: unknown) {
      throw this.asBadRequest(error);
    }
  }

  private async verifiedAsync<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      throw this.asBadRequest(error);
    }
  }

  private asBadRequest(error: unknown): Error {
    if (error instanceof WebhookVerificationError) {
      this.logger.warn(`Webhook rejected: ${error.message}`);
      return new BadRequestException('Webhook rejected');
    }
    if (error instanceof SyntaxError) {
      this.logger.warn('Webhook rejected: body is not JSON');
      return new BadRequestException('Webhook rejected');
    }
    return error instanceof Error ? error : new Error('Webhook failed');
  }
}

/** Exported for the spec, which asserts the platform each surface is priced at. */
export const DEVICE_BILLING_PLATFORM: BillingPlatform = 'app-store';
