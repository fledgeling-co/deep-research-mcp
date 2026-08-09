import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { signedBillingHop } from './billing-link';

/**
 * The signed web → api billing hop.
 *
 * What is testable here is the property the whole link rests on: the signature
 * covers the **exact bytes sent**, and the payload is whatever the caller passed
 * rather than anything a browser could influence. The route that supplies that
 * payload — and the fact that it reads neither id from the request — is asserted
 * against a real request in `e2e/fleet-link.spec.ts`, because a Route Handler
 * needs a real `NextRequest` and a real session cookie to mean anything.
 */
const SECRET = 'a-long-random-internal-billing-secret';
const API = 'http://api.internal:3101';

const sign = (raw: string, secret = SECRET) =>
  createHmac('sha256', secret).update(raw).digest('hex');

type Captured = { url: string; body: string; signature: string | null };

function captureFetch(response: unknown, status = 200): { calls: Captured[] } {
  const calls: Captured[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    calls.push({
      url,
      body: String(init.body),
      signature: headers['x-dossier-signature'] ?? null,
    });
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(response),
    } as Response);
  });
  return { calls };
}

describe('signedBillingHop', () => {
  beforeEach(() => {
    process.env.API_INTERNAL_URL = API;
    process.env.INTERNAL_BILLING_SECRET = SECRET;
  });

  afterEach(() => {
    delete process.env.API_INTERNAL_URL;
    delete process.env.INTERNAL_BILLING_SECRET;
    vi.unstubAllGlobals();
  });

  it('signs the exact bytes it sends', async () => {
    const { calls } = captureFetch({ kind: 'linked', adopted: 0 });

    await signedBillingHop('link', { fleetId: 'flt_1', accountId: 'acct_luke' });

    const sent = calls[0];
    expect(sent).toBeDefined();
    // Over the raw body rather than a re-serialisation: two JSON encoders order
    // keys differently and a signature over a re-serialisation fails
    // intermittently (CP §4 A08).
    expect(sent?.signature).toBe(sign(sent?.body ?? ''));
  });

  /**
   * A signature that authorised one fleet must not authorise another. The
   * mirror of `admin-hop`'s case, and the reason the guard signs the body rather
   * than a fixed string — which is also why the status READ is a POST.
   */
  it('produces a different signature for a different fleet', async () => {
    const first = captureFetch({ state: 'linked' });
    await signedBillingHop('link/status', { fleetId: 'flt_mine', accountId: 'acct_luke' });
    vi.unstubAllGlobals();

    const second = captureFetch({ state: 'linked' });
    await signedBillingHop('link/status', { fleetId: 'flt_yours', accountId: 'acct_luke' });

    expect(first.calls[0]?.signature).not.toBe(second.calls[0]?.signature);
  });

  it('sends only the two ids, and nothing else', async () => {
    const { calls } = captureFetch({ kind: 'linked', adopted: 0 });

    await signedBillingHop('link', { fleetId: 'flt_1', accountId: 'acct_luke' });

    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      fleetId: 'flt_1',
      accountId: 'acct_luke',
    });
  });

  it('reaches the route it was asked for', async () => {
    const link = captureFetch({ kind: 'linked', adopted: 0 });
    await signedBillingHop('link', { fleetId: 'flt_1', accountId: 'acct_luke' });
    expect(link.calls[0]?.url).toBe(`${API}/v1/billing/link`);
    vi.unstubAllGlobals();

    const status = captureFetch({ state: 'unlinked' });
    await signedBillingHop('link/status', { fleetId: 'flt_1', accountId: 'acct_luke' });
    expect(status.calls[0]?.url).toBe(`${API}/v1/billing/link/status`);
  });

  /** Fails closed and says which way (BP §6.8), rather than faking a success. */
  it('answers null when the hop is not configured', async () => {
    delete process.env.INTERNAL_BILLING_SECRET;
    captureFetch({ kind: 'linked', adopted: 0 });

    await expect(
      signedBillingHop('link', { fleetId: 'flt_1', accountId: 'acct_luke' }),
    ).resolves.toBeNull();
  });

  it('answers null on an upstream refusal rather than passing a body through', async () => {
    captureFetch({ error: 'Unsigned' }, 401);

    await expect(
      signedBillingHop('link', { fleetId: 'flt_1', accountId: 'acct_luke' }),
    ).resolves.toBeNull();
  });

  it('does not call the API at all when unconfigured', async () => {
    delete process.env.API_INTERNAL_URL;
    const { calls } = captureFetch({ state: 'unlinked' });

    await signedBillingHop('link/status', { fleetId: 'flt_1', accountId: 'acct_luke' });
    expect(calls).toEqual([]);
  });
});
