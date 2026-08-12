import { createHmac } from 'node:crypto';
import {
  HmacStripeWebhooks,
  JwsAppleWebhooks,
  STRIPE_GRACE_MS,
  STRIPE_TIMESTAMP_TOLERANCE_MS,
  WebhookVerificationError,
  planFromProductId,
} from './billing.webhooks';

const NOW = 1_786_233_600_000;
const SECRET = 'whsec_test_secret_value';

function stripeBody(over: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      id: 'evt_1',
      type: 'customer.subscription.updated',
      created: Math.floor(NOW / 1000),
      data: {
        object: {
          id: 'sub_1',
          status: 'active',
          current_period_end: Math.floor((NOW + 30 * 86_400_000) / 1000),
          cancel_at_period_end: false,
          metadata: { accountId: 'acct_luke', planId: 'monthly' },
          ...over,
        },
      },
    }),
    'utf8',
  );
}

function sign(body: Buffer, atMillis = NOW, secret = SECRET): string {
  const t = Math.floor(atMillis / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');
  return `t=${t},v1=${v1}`;
}

describe('HmacStripeWebhooks', () => {
  const verifier = new HmacStripeWebhooks(SECRET, () => NOW);

  it('accepts a correctly signed subscription event', () => {
    const body = stripeBody();
    const event = verifier.verifyAndParse(body, sign(body));

    expect(event).not.toBeNull();
    expect(event?.source).toBe('stripe');
    expect(event?.sourceKey).toBe('sub_1');
    expect(event?.accountId).toBe('acct_luke');
    expect(event?.planId).toBe('monthly');
    expect(event?.revokedAt).toBeNull();
    expect(event?.graceUntil).toBeNull();
  });

  it('rejects a signature computed with a different secret', () => {
    const body = stripeBody();
    expect(() => verifier.verifyAndParse(body, sign(body, NOW, 'whsec_wrong'))).toThrow(
      WebhookVerificationError,
    );
  });

  it('rejects a body that changed after it was signed', () => {
    const signature = sign(stripeBody());
    expect(() => verifier.verifyAndParse(stripeBody({ id: 'sub_other' }), signature)).toThrow(
      WebhookVerificationError,
    );
  });

  /** Without this a captured payload replays for ever. */
  it('rejects a signature older than the tolerance', () => {
    const stale = NOW - STRIPE_TIMESTAMP_TOLERANCE_MS - 1000;
    const body = stripeBody();
    expect(() => verifier.verifyAndParse(body, sign(body, stale))).toThrow(
      /outside the tolerance/,
    );
  });

  it('rejects a missing or malformed signature header', () => {
    const body = stripeBody();
    expect(() => verifier.verifyAndParse(body, undefined)).toThrow(/Missing stripe-signature/);
    expect(() => verifier.verifyAndParse(body, 'nonsense')).toThrow(/Malformed/);
  });

  /** Fails closed (BP §6.8): a missing secret must never mean "accept anything". */
  it('refuses everything when the signing secret is unset', () => {
    const unconfigured = new HmacStripeWebhooks(undefined, () => NOW);
    const body = stripeBody();
    expect(() => unconfigured.verifyAndParse(body, sign(body))).toThrow(
      /STRIPE_WEBHOOK_SECRET is not set/,
    );
  });

  it('ignores a verified event that is not about a subscription', () => {
    const body = Buffer.from(
      JSON.stringify({
        id: 'evt_2',
        type: 'payment_intent.succeeded',
        created: Math.floor(NOW / 1000),
        data: { object: {} },
      }),
      'utf8',
    );
    expect(verifier.verifyAndParse(body, sign(body))).toBeNull();
  });

  /**
   * We set `planId` at checkout, so its absence means a subscription created
   * outside our flow. Guessing a tier for it would entitle someone at a level
   * nobody sold them.
   */
  it('ignores a subscription with no plan metadata rather than guessing a tier', () => {
    const body = stripeBody({ metadata: { accountId: 'acct_luke' } });
    expect(verifier.verifyAndParse(body, sign(body))).toBeNull();
  });

  it('treats past_due as grace rather than as an immediate cut-off', () => {
    const body = stripeBody({ status: 'past_due' });
    const event = verifier.verifyAndParse(body, sign(body));
    expect(event?.graceUntil).toBe((event?.currentPeriodEnd ?? 0) + STRIPE_GRACE_MS);
  });

  it('revokes a subscription Stripe has ended, using Stripe own timestamp', () => {
    const endedAt = Math.floor((NOW - 1000) / 1000);
    const body = stripeBody({ status: 'canceled', ended_at: endedAt });
    const event = verifier.verifyAndParse(body, sign(body));
    expect(event?.revokedAt).toBe(endedAt * 1000);
  });

  it('does not revoke a live subscription that merely carries an ended_at of null', () => {
    const body = stripeBody({ ended_at: null });
    expect(verifier.verifyAndParse(body, sign(body))?.revokedAt).toBeNull();
  });
});

describe('JwsAppleWebhooks', () => {
  const ROOT = 'AA:BB:CC:DD';

  /**
   * The refusals that need no valid document to express.
   *
   * The positive path — and every refusal that is a *mutation* of an accepted
   * document — lives in `billing.apple-chain.spec.ts`, which generates its own
   * certificate authority. Until that existed this suite was refusals only, and
   * a verifier tested only on refusals could be `return false` and pass all of
   * them. The two files are the pair; neither is evidence alone.
   */
  const verifier = new JwsAppleWebhooks(ROOT, 'app.dossier.ios', () => NOW);

  const body = (signedPayload: string): Buffer =>
    Buffer.from(JSON.stringify({ signedPayload }), 'utf8');

  const jws = (header: object, payload: object = {}): string =>
    [
      Buffer.from(JSON.stringify(header)).toString('base64url'),
      Buffer.from(JSON.stringify(payload)).toString('base64url'),
      Buffer.from('signature').toString('base64url'),
    ].join('.');

  /** Fails closed: without the pin, any chain that validates is "Apple". */
  it('refuses everything when no root fingerprint is pinned', async () => {
    const unpinned = new JwsAppleWebhooks(undefined, 'app.dossier.ios', () => NOW);
    await expect(unpinned.verifyAndParse(body(jws({ alg: 'ES256', x5c: ['a', 'b'] })))).rejects.toThrow(
      /APPLE_ROOT_CA_FINGERPRINTS is not set/,
    );
  });

  it('refuses a body with no signedPayload', async () => {
    await expect(verifier.verifyAndParse(Buffer.from('{}', 'utf8'))).rejects.toThrow(
      /Missing signedPayload/,
    );
  });

  it('refuses a token that is not three segments', async () => {
    await expect(verifier.verifyAndParse(body('one.two'))).rejects.toThrow(/Malformed JWS/);
  });

  /** An unpinned `alg` is the oldest JWS attack there is. */
  it('refuses an algorithm other than ES256', async () => {
    await expect(
      verifier.verifyAndParse(body(jws({ alg: 'none', x5c: ['a', 'b'] }))),
    ).rejects.toThrow(/Unsupported JWS header/);
    await expect(
      verifier.verifyAndParse(body(jws({ alg: 'HS256', x5c: ['a', 'b'] }))),
    ).rejects.toThrow(/Unsupported JWS header/);
  });

  it('refuses a header with no certificate chain', async () => {
    await expect(verifier.verifyAndParse(body(jws({ alg: 'ES256' })))).rejects.toThrow(
      /Unsupported JWS header/,
    );
  });

  it('refuses a chain whose certificates do not parse', async () => {
    await expect(
      verifier.verifyAndParse(body(jws({ alg: 'ES256', x5c: ['not-a-certificate', 'nor-this'] }))),
    ).rejects.toThrow(/Malformed certificate/);
  });

  it('refuses a JSON body that is not JSON at all', async () => {
    await expect(verifier.verifyAndParse(Buffer.from('<html>', 'utf8'))).rejects.toThrow();
  });
});

describe('planFromProductId', () => {
  it('maps our product ids onto plans', () => {
    expect(planFromProductId('app.dossier.cloud.monthly')).toBe('monthly');
    expect(planFromProductId('app.dossier.cloud.annual')).toBe('annual');
  });

  /** A product we do not sell yields null, never a plan name made up from a string. */
  it('returns null for anything we do not sell', () => {
    expect(planFromProductId('app.dossier.cloud.lifetime')).toBeNull();
    expect(planFromProductId('com.someone.else.monthly.plus')).toBeNull();
    expect(planFromProductId('')).toBeNull();
  });
});
