import { Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual, verify as verifySignature, X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { planSchema } from '@dossier/contract';
import type { BillingEvent, StripeWebhooks, AppleWebhooks } from './ports';

/**
 * Verifying, then parsing — and there is no way to do it in the other order.
 *
 * BP §11 and CP §4 A08 both say verify the signature before parsing the body.
 * Written as a rule, that leaves a future contributor free to reach for
 * `JSON.parse` first and a reviewer to notice. Written as this shape — the only
 * function that returns a `BillingEvent` is the one that verifies — an
 * unverified body has no type to become.
 *
 * Both verifiers return `null` for a payload that is genuine but does not change
 * an entitlement (Stripe sends dozens of event types; Apple sends `TEST`). That
 * is a 200 and not an error: a webhook endpoint that 4xx's on an event it simply
 * does not care about teaches the provider to retry it for a day.
 */

export class WebhookVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookVerificationError';
  }
}

// ── Stripe ───────────────────────────────────────────────────────────────────

/**
 * How long a `past_due` subscription keeps access while Stripe retries.
 *
 * OUR policy, not Stripe's. Stripe's Smart Retries run for weeks but the
 * subscription object publishes no deadline, so there is no field to read. Seven
 * days is long enough to cover a re-issued card and short enough that a genuinely
 * dead subscription is not running cloud jobs for a month.
 */
export const STRIPE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** Reject a signature whose timestamp is older than this — replay defence. */
export const STRIPE_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

const stripeSubscriptionSchema = z.object({
  id: z.string().min(1).max(128),
  status: z.string().min(1).max(40),
  current_period_end: z.number().int().nonnegative(),
  ended_at: z.number().int().nonnegative().nullish(),
  cancel_at_period_end: z.boolean().default(false),
  metadata: z
    .object({
      accountId: z.string().min(1).max(128).optional(),
      planId: planSchema.optional(),
    })
    .default({}),
});

const stripeEventSchema = z.object({
  id: z.string().min(1).max(128),
  type: z.string().min(1).max(120),
  created: z.number().int().nonnegative(),
  data: z.object({ object: z.unknown() }),
});

/**
 * Stripe signature verification, by hand rather than through the SDK.
 *
 * The scheme is documented and small — HMAC-SHA256 over `${timestamp}.${body}`
 * with the endpoint's `whsec_` secret — and doing it here buys three things: no
 * new dependency and therefore no lockfile churn on a branch that has to rebase
 * onto a shared integration branch; a constant-time compare this file owns; and
 * an explicit timestamp tolerance, without which a captured payload replays for
 * ever.
 */
@Injectable()
export class HmacStripeWebhooks implements StripeWebhooks {
  private readonly logger = new Logger(HmacStripeWebhooks.name);

  constructor(
    private readonly secret = process.env.STRIPE_WEBHOOK_SECRET,
    private readonly now: () => number = Date.now,
  ) {}

  verifyAndParse(rawBody: Buffer, signatureHeader: string | undefined): BillingEvent | null {
    // Fails closed (BP §6.8). A missing signing secret must never mean "accept
    // anything" — this endpoint writes entitlements.
    if (this.secret === undefined || this.secret.length === 0) {
      throw new WebhookVerificationError('STRIPE_WEBHOOK_SECRET is not set');
    }
    if (signatureHeader === undefined) {
      throw new WebhookVerificationError('Missing stripe-signature');
    }

    const parts = new Map(
      signatureHeader.split(',').map((pair) => {
        const [k, v] = pair.split('=', 2);
        return [k?.trim() ?? '', v?.trim() ?? ''] as const;
      }),
    );
    const timestamp = parts.get('t');
    const provided = parts.get('v1');
    if (timestamp === undefined || provided === undefined) {
      throw new WebhookVerificationError('Malformed stripe-signature');
    }

    const age = Math.abs(this.now() - Number(timestamp) * 1000);
    if (!Number.isFinite(age) || age > STRIPE_TIMESTAMP_TOLERANCE_MS) {
      throw new WebhookVerificationError('stripe-signature timestamp is outside the tolerance');
    }

    const expected = createHmac('sha256', this.secret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new WebhookVerificationError('stripe-signature does not match');
    }

    // Only now.
    const envelope = stripeEventSchema.safeParse(JSON.parse(rawBody.toString('utf8')));
    if (!envelope.success) throw new WebhookVerificationError('Unrecognised Stripe event envelope');
    if (!envelope.data.type.startsWith('customer.subscription.')) return null;

    const subscription = stripeSubscriptionSchema.safeParse(envelope.data.data.object);
    if (!subscription.success) {
      this.logger.warn(`Stripe ${envelope.data.type} carried no usable subscription`);
      return null;
    }
    const sub = subscription.data;
    const { accountId, planId } = sub.metadata;
    if (planId === undefined) {
      // We set this at checkout, so its absence means a subscription created
      // outside our flow. Refusing to guess a plan is better than entitling
      // someone at a tier nobody sold them.
      this.logger.warn(`Stripe subscription ${sub.id} has no planId metadata; ignored`);
      return null;
    }

    const periodEnd = sub.current_period_end * 1000;
    const endedAt = sub.ended_at == null ? null : sub.ended_at * 1000;

    return {
      source: 'stripe',
      eventId: envelope.data.id,
      sequence: envelope.data.created * 1000,
      sourceKey: sub.id,
      accountId: accountId ?? null,
      planId,
      currentPeriodEnd: periodEnd,
      // `past_due` is Stripe retrying, which is grace. Every other non-live
      // status has no retry in flight and therefore no grace.
      graceUntil: sub.status === 'past_due' ? periodEnd + STRIPE_GRACE_MS : null,
      // A subscription Stripe has ENDED is over now, whatever the period said —
      // this is the shape a refund takes on the web, and `ended_at` is Stripe's
      // own field rather than a time we invented.
      revokedAt: endedAt !== null && ENDED_STATUSES.has(sub.status) ? endedAt : null,
      cancelAtPeriodEnd: sub.cancel_at_period_end,
    };
  }
}

const ENDED_STATUSES = new Set(['canceled', 'unpaid', 'incomplete_expired']);

// ── Apple ────────────────────────────────────────────────────────────────────

const appleTransactionSchema = z.object({
  /**
   * The transaction's own id. Unique per transaction where
   * `originalTransactionId` is shared by every renewal of one subscription, so
   * this is the idempotency key for a client-submitted transaction — the role
   * `notificationUUID` plays for a notification.
   *
   * Optional because a notification's transaction info is keyed by its
   * enclosing `notificationUUID` and does not need it; `verifyTransaction`
   * requires it explicitly.
   */
  transactionId: z.string().min(1).max(128).nullish(),
  originalTransactionId: z.string().min(1).max(128),
  productId: z.string().min(1).max(200),
  expiresDate: z.number().int().nonnegative().nullish(),
  revocationDate: z.number().int().nonnegative().nullish(),
  appAccountToken: z.string().min(1).max(128).nullish(),
  /** The till's ordering clock, when the transaction carries its own. */
  signedDate: z.number().int().nonnegative().nullish(),
  /**
   * `Auto-Renewable Subscription` for the things we sell. Checked rather than
   * assumed: a consumable or a non-renewing product reaching the grant path
   * would be entitled with an expiry nobody set.
   */
  type: z.string().max(80).nullish(),
});

const appleRenewalSchema = z.object({
  autoRenewStatus: z.number().int().nullish(),
  gracePeriodExpiresDate: z.number().int().nonnegative().nullish(),
});

const appleNotificationSchema = z.object({
  notificationType: z.string().min(1).max(60),
  subtype: z.string().max(60).nullish(),
  notificationUUID: z.string().min(1).max(128),
  signedDate: z.number().int().nonnegative(),
  data: z
    .object({
      signedTransactionInfo: z.string().min(1).optional(),
      signedRenewalInfo: z.string().min(1).optional(),
    })
    .optional(),
});

const jwsHeaderSchema = z.object({
  alg: z.literal('ES256'),
  x5c: z.array(z.string().min(1)).min(2).max(5),
});

/**
 * App Store Server Notifications V2, verified against Apple's certificate chain.
 *
 * Node's own `X509Certificate` does the X.509 work — this composes a
 * purpose-built API rather than hand-rolling certificate parsing. What the code
 * still has to get right is the policy around it, and all of it fails closed:
 *
 * - **The root is pinned by fingerprint, from configuration.** Without
 *   `APPLE_ROOT_CA_FINGERPRINTS` this verifier refuses every payload. A chain
 *   that validates to an attacker's own root validates perfectly; the pin is the
 *   only thing that makes the chain mean "Apple".
 * - **`alg` is pinned to ES256** and read from a schema, never trusted as
 *   whatever the header claims. An unpinned `alg` is the oldest JWS attack there
 *   is.
 * - **Validity windows are checked on every certificate in the chain.**
 * - **The nested payloads are verified too.** `signedTransactionInfo` and
 *   `signedRenewalInfo` are separate JWS documents; decoding them without
 *   verifying would leave the actual facts — the expiry, the revocation date —
 *   unauthenticated inside an authenticated envelope.
 *
 * Exercised in **both** directions. `billing.apple-chain.spec.ts` generates its
 * own root → intermediate → leaf chain with `openssl`, pins the generated root
 * through this class's own constructor argument, and asserts that a well-formed
 * document is accepted and that each single-fact mutation of it is refused. A
 * verifier tested only on refusals could be `return false` and pass every one of
 * them, which is why the positive path is not optional.
 */
@Injectable()
export class JwsAppleWebhooks implements AppleWebhooks {
  private readonly logger = new Logger(JwsAppleWebhooks.name);

  constructor(
    private readonly rootFingerprints = process.env.APPLE_ROOT_CA_FINGERPRINTS,
    private readonly bundleId = process.env.APPLE_BUNDLE_ID,
    private readonly now: () => number = Date.now,
    private readonly environment = process.env.APPLE_ENVIRONMENT,
  ) {}

  /**
   * Verify a transaction the CLIENT submitted, rather than one Apple pushed.
   *
   * The same chain verification, deliberately: one implementation, because two
   * would be two chances to drift on the question of whether money is real. The
   * differences are only what the two documents are:
   *
   * - The idempotency key is the transaction's own `transactionId`, where a
   *   notification's is its `notificationUUID`. Both are unique per delivery, so
   *   `apply` claims one event per submission and a resubmission grants once.
   * - `environment` is REQUIRED here rather than merely checked. A sandbox
   *   transaction is signed by the same chain and carries the same bundle id, so
   *   every other check passes on one — and sandbox purchases are free. A client
   *   picks which server it talks to, so running this path unpinned would make
   *   production entitlements mintable at no cost.
   * - There is no revocation branch. A refund arrives as a notification; a
   *   client submitting one would be a device reporting its own refund.
   */
  async verifyTransaction(token: string): Promise<BillingEvent | null> {
    if (this.environment === undefined || this.environment.length === 0) {
      throw new WebhookVerificationError('APPLE_ENVIRONMENT is not set');
    }

    const parsed = appleTransactionSchema.safeParse(this.verifyJws(token));
    if (!parsed.success) throw new WebhookVerificationError('Unrecognised Apple transaction');
    const transaction = parsed.data;

    const transactionId = transaction.transactionId;
    if (transactionId === undefined || transactionId === null) {
      throw new WebhookVerificationError('Transaction carries no transactionId');
    }

    // Only auto-renewable subscriptions entitle. Anything else reaching here
    // would be granted with an expiry nobody sold.
    if (transaction.type != null && transaction.type !== APPLE_SUBSCRIPTION_TYPE) {
      throw new WebhookVerificationError(`Transaction is a ${transaction.type}, not a subscription`);
    }

    const planId = planFromProductId(transaction.productId);
    if (planId === null) {
      this.logger.warn(`Apple product ${transaction.productId} is not one of ours; ignored`);
      return null;
    }

    return {
      source: 'apple',
      eventId: transactionId,
      sequence: transaction.signedDate ?? 0,
      sourceKey: transaction.originalTransactionId,
      // From the signed document, never from the request body. A body field
      // naming an account would be an IDOR with a valid signature on it.
      accountId: transaction.appAccountToken ?? null,
      planId,
      currentPeriodEnd: transaction.expiresDate ?? 0,
      // Grace lives in renewal info, which a transaction does not carry. The
      // server owns grace and the device never invents one.
      graceUntil: null,
      revokedAt: transaction.revocationDate ?? null,
      cancelAtPeriodEnd: false,
    };
  }

  async verifyAndParse(rawBody: Buffer): Promise<BillingEvent | null> {
    const body = z
      .object({ signedPayload: z.string().min(1).max(100_000) })
      .safeParse(JSON.parse(rawBody.toString('utf8')));
    if (!body.success) throw new WebhookVerificationError('Missing signedPayload');

    const payload = appleNotificationSchema.safeParse(this.verifyJws(body.data.signedPayload));
    if (!payload.success) throw new WebhookVerificationError('Unrecognised Apple notification');
    const notification = payload.data;

    if (notification.notificationType === 'TEST') return null;

    const signedTransaction = notification.data?.signedTransactionInfo;
    if (signedTransaction === undefined) {
      this.logger.debug(`Apple ${notification.notificationType} carries no transaction; ignored`);
      return null;
    }
    const transaction = appleTransactionSchema.safeParse(this.verifyJws(signedTransaction));
    if (!transaction.success) throw new WebhookVerificationError('Unrecognised Apple transaction');

    const signedRenewal = notification.data?.signedRenewalInfo;
    const renewal =
      signedRenewal === undefined
        ? null
        : appleRenewalSchema.safeParse(this.verifyJws(signedRenewal));
    if (renewal !== null && !renewal.success) {
      throw new WebhookVerificationError('Unrecognised Apple renewal info');
    }

    const planId = planFromProductId(transaction.data.productId);
    if (planId === null) {
      this.logger.warn(`Apple product ${transaction.data.productId} is not one of ours; ignored`);
      return null;
    }

    const revoked = transaction.data.revocationDate ?? null;
    const isRevocation =
      notification.notificationType === 'REFUND' || notification.notificationType === 'REVOKE';

    return {
      source: 'apple',
      eventId: notification.notificationUUID,
      sequence: notification.signedDate,
      sourceKey: transaction.data.originalTransactionId,
      // Set by us when the purchase was made and echoed back. Never a free-form
      // body field naming an account, which would be an IDOR with a valid
      // signature on it.
      accountId: transaction.data.appAccountToken ?? null,
      planId,
      currentPeriodEnd: transaction.data.expiresDate ?? 0,
      graceUntil: renewal?.success ? (renewal.data.gracePeriodExpiresDate ?? null) : null,
      // A REFUND notification without a revocationDate still revokes: Apple has
      // told us the money went back, and defaulting to "not revoked" because a
      // field was absent is the wrong way to be wrong about a refund.
      revokedAt: isRevocation ? (revoked ?? notification.signedDate) : revoked,
      cancelAtPeriodEnd: renewal?.success ? renewal.data.autoRenewStatus === 0 : false,
    };
  }

  /** Verify one JWS against the pinned chain and return its decoded payload. */
  private verifyJws(token: string): unknown {
    if (this.rootFingerprints === undefined || this.rootFingerprints.length === 0) {
      throw new WebhookVerificationError('APPLE_ROOT_CA_FINGERPRINTS is not set');
    }

    const segments = token.split('.');
    const [headerPart, payloadPart, signaturePart] = segments;
    if (
      segments.length !== 3 ||
      headerPart === undefined ||
      payloadPart === undefined ||
      signaturePart === undefined
    ) {
      throw new WebhookVerificationError('Malformed JWS');
    }

    const header = jwsHeaderSchema.safeParse(decodeSegment(headerPart));
    if (!header.success) throw new WebhookVerificationError('Unsupported JWS header');

    const chain = header.data.x5c.map((der) => {
      try {
        return new X509Certificate(Buffer.from(der, 'base64'));
      } catch {
        throw new WebhookVerificationError('Malformed certificate in x5c');
      }
    });

    const [leaf] = chain;
    const root = chain[chain.length - 1];
    if (leaf === undefined || root === undefined) {
      throw new WebhookVerificationError('Empty certificate chain');
    }

    const pinned = new Set(
      this.rootFingerprints
        .split(',')
        .map((value) => value.trim().toUpperCase().replaceAll(':', ''))
        .filter((value) => value.length > 0),
    );
    if (!pinned.has(root.fingerprint256.toUpperCase().replaceAll(':', ''))) {
      throw new WebhookVerificationError('Certificate chain does not end at a pinned Apple root');
    }

    const at = this.now();
    for (const certificate of chain) {
      if (Date.parse(certificate.validFrom) > at || Date.parse(certificate.validTo) < at) {
        throw new WebhookVerificationError('A certificate in the chain is outside its validity');
      }
    }

    for (let index = 0; index + 1 < chain.length; index += 1) {
      const child = chain[index];
      const issuer = chain[index + 1];
      if (child === undefined || issuer === undefined) break;
      if (!child.checkIssued(issuer) || !child.verify(issuer.publicKey)) {
        throw new WebhookVerificationError('Certificate chain does not verify');
      }
    }

    // JWS ES256 signatures are raw r‖s, not DER — `ieee-p1363` is what says so.
    // Without it a valid signature is rejected and, worse, the failure looks
    // like a configuration problem rather than an encoding one.
    const signed = Buffer.from(`${headerPart}.${payloadPart}`, 'utf8');
    const signature = Buffer.from(signaturePart, 'base64url');
    const ok = verifySignature(
      'sha256',
      signed,
      { key: leaf.publicKey, dsaEncoding: 'ieee-p1363' },
      signature,
    );
    if (!ok) throw new WebhookVerificationError('JWS signature does not verify');

    const claims = decodeSegment(payloadPart);
    this.assertBundle(claims);
    this.assertEnvironment(claims);
    return claims;
  }

  /**
   * A signature proves Apple signed it, not that it was about OUR app.
   *
   * Apple's chain signs every developer's notifications, so without this a
   * genuine notification for a different bundle id would be accepted and applied
   * to whichever `originalTransactionId` it named.
   */
  private assertBundle(claims: unknown): void {
    if (this.bundleId === undefined || this.bundleId.length === 0) return;
    const parsed = z.object({ bundleId: z.string().optional() }).safeParse(claims);
    const seen = parsed.success ? parsed.data.bundleId : undefined;
    if (seen !== undefined && seen !== this.bundleId) {
      throw new WebhookVerificationError('Notification is for a different bundle id');
    }
  }

  /**
   * A signature proves Apple signed it. It does NOT prove the money was real.
   *
   * Sandbox transactions are signed by the same certificate chain and carry the
   * same bundle id, so every other check in this verifier passes on one — and a
   * sandbox purchase costs nothing to make. `environment` is the only field that
   * separates them.
   *
   * The realistic way this goes wrong is not an attacker. It is App Store
   * Connect's sandbox notification URL pointed at the production endpoint, at
   * which point every TestFlight tester's free purchase silently grants a
   * production entitlement and nobody is doing anything wrong.
   *
   * Two shapes, because the two documents put it in different places: a
   * transaction carries `environment` at the top level, a notification carries
   * it at `data.environment`.
   *
   * Inert when unpinned, matching `assertBundle` — configuring it is a
   * deployment requirement rather than something that refuses at runtime. But
   * once pinned it is fail-closed on its own axis: a payload carrying NO
   * environment at all is refused rather than waved through, because "the field
   * was missing" is not evidence the money was real. `verifyTransaction`
   * additionally refuses to run unpinned at all.
   */
  private assertEnvironment(claims: unknown): void {
    if (this.environment === undefined || this.environment.length === 0) return;
    const parsed = z
      .object({
        environment: z.string().optional(),
        data: z.object({ environment: z.string().optional() }).optional(),
      })
      .safeParse(claims);
    if (!parsed.success) return;
    const seen = parsed.data.environment ?? parsed.data.data?.environment;
    if (seen === undefined) {
      throw new WebhookVerificationError('Payload declares no environment');
    }
    if (seen !== this.environment) {
      throw new WebhookVerificationError(`Payload is from the ${seen} environment`);
    }
  }
}

/** Apple's own spelling for the only product type that entitles here. */
const APPLE_SUBSCRIPTION_TYPE = 'Auto-Renewable Subscription';

function decodeSegment(segment: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  } catch {
    throw new WebhookVerificationError('Malformed JWS segment');
  }
}

/**
 * `app.dossier.cloud.monthly` -> `monthly`.
 *
 * Matched against the plan enum rather than split on the last dot, so a product
 * id we do not sell yields null instead of a plan name we made up from a string.
 */
export function planFromProductId(productId: string): BillingEvent['planId'] | null {
  const tail = productId.slice(productId.lastIndexOf('.') + 1);
  const parsed = planSchema.safeParse(tail);
  return parsed.success ? parsed.data : null;
}
