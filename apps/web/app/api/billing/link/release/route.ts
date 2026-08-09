import { NextResponse, type NextRequest } from 'next/server';
import { fleetReleaseOutcomeSchema } from '@dossier/contract';
import { getSession } from '@/lib/auth-server';
import { resolveBrowserOwner } from '@/lib/devices';
import { signedBillingHop } from '@/lib/billing-link';

export const runtime = 'nodejs';

/**
 * Detach this browser's fleet from the signed-in account — the BFF hop (BP §24).
 *
 * **This route reads no body at all**, for exactly the reasons its sibling
 * `/api/billing/link` states: `accountId` comes from the session and `fleetId`
 * from the httpOnly device credential, so neither can be asserted by whoever is
 * calling.
 *
 * The reason it matters *here* is different, and worth saying rather than
 * inheriting. On `link`, a body-supplied `fleetId` would let a signed-in user
 * take a stranger's machines. On `release`, it would let them **strand** a
 * stranger's machines — name any fleet, detach it, and its owner loses cloud
 * without ever having met the caller. That the API also refuses (the account id
 * is in its delete filter) is the second lock, not the first: this route never
 * puts a fleet id on the wire that the caller chose.
 *
 * Both refusals arrive as a 200 carrying their `kind` and are passed through
 * unchanged. `not-linked` is not an error — it is what a second press means —
 * and `owned-elsewhere` has a screen (spec §8.1).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  // Auth BEFORE anything else (CP §6.1).
  const session = await getSession();
  if (session === null) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Route Handlers have no built-in CSRF protection (CP §3). `sameSite: strict`
  // on the session cookie covers most of it; this is the explicit belt, and it
  // matters here for the same reason it matters on `link` — this route writes,
  // and what it writes is destructive.
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin !== null && host !== null && new URL(origin).host !== host) {
    return NextResponse.json({ error: 'Bad origin' }, { status: 403 });
  }

  const resolved = await resolveBrowserOwner();
  if (!resolved.ok) {
    return resolved.status === 401
      ? NextResponse.json({ error: 'This browser is not paired to a device' }, { status: 401 })
      : NextResponse.json({ error: 'Could not check your device' }, { status: 502 });
  }

  const hop = await signedBillingHop('link/release', {
    fleetId: resolved.owner.fleetId,
    accountId: session.userId,
  });
  if (hop === null) {
    // Fails closed and says which way (BP §6.8). A fake success would be worse
    // on a detach than on an attach: the user would believe their machines are
    // off the account and stop looking, while the account still holds them.
    return NextResponse.json({ error: 'Billing is not configured' }, { status: 503 });
  }

  const outcome = fleetReleaseOutcomeSchema.safeParse(hop);
  if (!outcome.success) {
    return NextResponse.json({ error: 'Could not detach these machines' }, { status: 502 });
  }
  return NextResponse.json(outcome.data, { headers: { 'Cache-Control': 'no-store' } });
}
