import { NextResponse, type NextRequest } from 'next/server';
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { getSession } from '@/lib/auth-server';

export const runtime = 'nodejs';

/**
 * Open the billing portal — the BFF hop (BP §24).
 *
 * Deliberately the same shape as `../checkout/route.ts`, line for line, and the
 * duplication is the point: these two routes are the only paths from a browser
 * to money, and a divergence between them is a hole in exactly one of them. The
 * ordering is what carries the safety.
 *
 * **The account comes from the session and there is no body at all.** A route
 * that accepted an account id would let any signed-in user open someone else's
 * billing portal, which is both the IDOR BP §9 names and, here, a disclosure of
 * their card and invoice history. There is nothing for a caller to choose: the
 * portal manages whatever that account already holds, and the subscription id is
 * read from the stored record inside `apps/api`.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  // Auth first (CP §6.1), before anything else touches the request.
  const session = await getSession();
  if (session === null) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Route Handlers have no built-in CSRF protection (CP §3). `sameSite: strict`
  // on the session cookie covers most of it; this is the explicit belt.
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin !== null && host !== null && new URL(origin).host !== host) {
    return NextResponse.json({ error: 'Bad origin' }, { status: 403 });
  }

  const apiUrl = process.env.API_INTERNAL_URL;
  const secret = process.env.INTERNAL_BILLING_SECRET;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (apiUrl === undefined || secret === undefined || appUrl === undefined) {
    // Fails closed and says which way (BP §6.8). A fake success would send a
    // paying customer to a page that silently does nothing.
    return NextResponse.json({ error: 'Billing is not configured' }, { status: 503 });
  }

  const payload = JSON.stringify({
    accountId: session.userId,
    returnUrl: `${appUrl.replace(/\/$/, '')}/pricing`,
  });

  const response = await fetch(`${apiUrl.replace(/\/$/, '')}/v1/billing/portal`, {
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
    return NextResponse.json({ error: 'Could not open the billing portal' }, { status: 502 });
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: 'Could not open the billing portal' }, { status: 502 });
  }

  // A refusal is a 200 with `ok: false` — "nothing to manage" and "yours is an
  // App Store subscription" are screens, not errors. Passed through as-is.
  const result = z
    .discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), url: z.string().url() }),
      z.object({ ok: z.literal(false), reason: z.string().max(300) }),
    ])
    .safeParse(body);
  if (!result.success) {
    return NextResponse.json({ error: 'Could not open the billing portal' }, { status: 502 });
  }
  return NextResponse.json(result.data);
}
