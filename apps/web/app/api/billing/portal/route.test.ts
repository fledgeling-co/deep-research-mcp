import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The billing BFF hop, exercised through the route's own exported handler.
 *
 * The three refusals here are the reason this file exists. Each one is a
 * property of the ORDER things happen in, and order is what a reviewer reading
 * a diff is worst at checking:
 *
 *   - the session is read **before** anything else touches the request;
 *   - the origin is checked **before** the outbound call, not after;
 *   - missing configuration fails **closed** rather than answering a fake
 *     success that sends a paying customer somewhere that does nothing.
 *
 * `process.env` is read per request by design, which is what lets the
 * not-configured case be tested at all.
 */

const session = vi.hoisted(() => ({ current: null as { userId: string } | null }));
vi.mock('@/lib/auth-server', () => ({
  getSession: () => Promise.resolve(session.current),
}));

const ORIGINAL = { ...process.env };

async function route() {
  return import('./route');
}

function configured(): void {
  process.env.API_INTERNAL_URL = 'http://api.dossier.test';
  process.env.INTERNAL_BILLING_SECRET = 'a-secret-long-enough-to-sign-with';
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.dossier.test';
}

const post = (headers: Record<string, string> = {}): Request =>
  new Request('https://app.dossier.test/api/billing/portal', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
  });

beforeEach(() => {
  session.current = { userId: 'acct_luke' };
  configured();
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...ORIGINAL };
});

describe('POST /api/billing/portal', () => {
  it('answers 401 to a signed-out caller, without reading anything else', async () => {
    session.current = null;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { POST } = await route();

    const response = await POST(post() as never);
    expect(response.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers 403 to a cross-origin caller, before it calls anything', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { POST } = await route();

    const response = await POST(
      post({ origin: 'https://evil.example', host: 'app.dossier.test' }) as never,
    );
    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers 503 when billing is not configured, rather than a fake success', async () => {
    delete process.env.INTERNAL_BILLING_SECRET;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { POST } = await route();

    const response = await POST(post() as never);
    expect(response.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('signs the hop and takes the account from the SESSION, never from the caller', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, url: 'https://billing.stripe.com/p/session/x' }), {
        status: 200,
      }),
    );
    const { POST } = await route();

    const response = await POST(post() as never);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      url: 'https://billing.stripe.com/p/session/x',
    });

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.dossier.test/v1/billing/portal');
    expect(JSON.parse(String(init.body))).toEqual({
      accountId: 'acct_luke',
      returnUrl: 'https://app.dossier.test/pricing',
    });
    expect((init.headers as Record<string, string>)['x-dossier-signature']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('passes a refusal through as a 200 the pricing page can render', async () => {
    // "Yours is an App Store subscription" is a screen, not an error — an error
    // status would push the client into a path that has none of that copy.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: false, reason: 'Subscribed on the App Store.' }), {
        status: 200,
      }),
    );
    const { POST } = await route();

    const response = await POST(post() as never);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      reason: 'Subscribed on the App Store.',
    });
  });

  it('answers 502 rather than forwarding a body it could not recognise', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>gateway error</html>', { status: 200 }),
    );
    const { POST } = await route();

    expect((await POST(post() as never)).status).toBe(502);
  });
});
