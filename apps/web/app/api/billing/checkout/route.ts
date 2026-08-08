import { NextResponse, type NextRequest } from 'next/server';
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { planSchema } from '@dossier/contract';
import { getSession } from '@/lib/auth-server';

export const runtime = 'nodejs';

const bodySchema = z.object({ planId: planSchema }).strict();

/**
 * Start a checkout — the BFF hop (BP §24).
 *
 * The browser never talks to `apps/api` directly, and the reason is visible in
 * this file's four lines of body: **the account id comes from the session, not
 * from the request.** A route that accepted an account id would let any signed-
 * in user open a checkout against someone else's account, which is the IDOR
 * BP §9 calls the number one bug in App Router APIs.
 *
 * Nor does the caller choose a price. It sends a plan id from a closed set; the
 * price behind it lives in `apps/api`'s configuration.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  // Auth BEFORE body parsing (CP §6.1): `request.json()` materialises the
  // payload in memory, and an unauthenticated caller must not be able to make
  // this function read one.
  const session = await getSession();
  if (session === null) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Route Handlers have no built-in CSRF protection (CP §3). `sameSite: strict`
  // on the session cookie covers most of it; this is the explicit belt.
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin !== null && host !== null && new URL(origin).host !== host) {
    return NextResponse.json({ error: 'Bad origin' }, { status: 403 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid body' }, { status: 400 });

  const apiUrl = process.env.API_INTERNAL_URL;
  const secret = process.env.INTERNAL_BILLING_SECRET;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (apiUrl === undefined || secret === undefined || appUrl === undefined) {
    // Fails closed and says which way (BP §6.8). Returning a fake success here
    // would send a paying customer to a page that silently does nothing.
    return NextResponse.json({ error: 'Billing is not configured' }, { status: 503 });
  }

  const payload = JSON.stringify({
    accountId: session.userId,
    planId: parsed.data.planId,
    returnUrl: `${appUrl.replace(/\/$/, '')}/pricing`,
  });

  const response = await fetch(`${apiUrl.replace(/\/$/, '')}/v1/billing/checkout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      // Over the exact bytes sent, never a re-serialisation — two JSON encoders
      // order keys differently (CP §4 A08).
      'x-dossier-signature': createHmac('sha256', secret).update(payload).digest('hex'),
    },
    body: payload,
    signal: AbortSignal.timeout(10_000),
  });

  const text = await response.text();
  if (!response.ok) {
    return NextResponse.json({ error: 'Could not start checkout' }, { status: 502 });
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: 'Could not start checkout' }, { status: 502 });
  }

  // The API answers a refusal as a 200 with `ok: false` — an entitled user
  // reaching this endpoint is a normal thing that the UI has a screen for, not
  // an error. Passed through as-is so the client renders the reason.
  const result = z
    .discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), url: z.string().url() }),
      z.object({ ok: z.literal(false), reason: z.string().max(300) }),
    ])
    .safeParse(body);
  if (!result.success) {
    return NextResponse.json({ error: 'Could not start checkout' }, { status: 502 });
  }
  return NextResponse.json(result.data);
}
