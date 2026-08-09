import { NextResponse, type NextRequest } from 'next/server';
import { fleetLinkOutcomeSchema } from '@dossier/contract';
import { getSession } from '@/lib/auth-server';
import { resolveBrowserOwner } from '@/lib/devices';
import { signedBillingHop } from '@/lib/billing-link';

export const runtime = 'nodejs';

/**
 * Attach this browser's fleet to the signed-in account — the BFF hop (BP §24).
 *
 * **This route reads no body at all, and that is the security of it.** Both
 * identities are proven rather than asserted:
 *
 * - `accountId` comes from the session. A route that accepted one would let any
 *   signed-in user attach a fleet to somebody else's account — the IDOR BP §9
 *   calls the number one bug in App Router APIs, and the rule
 *   `/api/billing/checkout` already states in its own header.
 * - `fleetId` comes from `resolveBrowserOwner`, which resolves the httpOnly
 *   device credential through `GET /v1/fleet`. A route that accepted one would
 *   be strictly worse: a signed-in user could name any fleet at all and take
 *   over the machines — and the subscription — of a stranger they had never
 *   paired with.
 *
 * That is the same pair of proofs `POST /api/reports/claim` requires, for the
 * same reason. The session says who the account is; the device credential says
 * the caller is a member of the fleet that is moving.
 *
 * The API refuses a fleet another account already holds. That refusal arrives as
 * a 200 carrying `kind: 'owned-elsewhere'` and is passed through unchanged — the
 * caller is a UI with a screen for it (spec §6.1), and an error status would send
 * it down a path that has none of that.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  // Auth BEFORE anything else (CP §6.1). Nothing here is worth doing for a
  // caller who is not signed in, including resolving their device.
  const session = await getSession();
  if (session === null) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Route Handlers have no built-in CSRF protection (CP §3). `sameSite: strict`
  // on the session cookie covers most of it; this is the explicit belt, and it
  // matters more here than on a read because this route writes.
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

  const hop = await signedBillingHop('link', {
    fleetId: resolved.owner.fleetId,
    accountId: session.userId,
  });
  if (hop === null) {
    // Fails closed and says which way (BP §6.8). A fake success would tell a
    // paying customer their machines are attached when nothing was written.
    return NextResponse.json({ error: 'Billing is not configured' }, { status: 503 });
  }

  const outcome = fleetLinkOutcomeSchema.safeParse(hop);
  if (!outcome.success) {
    return NextResponse.json({ error: 'Could not attach these machines' }, { status: 502 });
  }
  return NextResponse.json(outcome.data, { headers: { 'Cache-Control': 'no-store' } });
}
