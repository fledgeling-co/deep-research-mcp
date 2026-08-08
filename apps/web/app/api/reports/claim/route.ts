import { NextResponse, type NextRequest } from 'next/server';
import { resolveBrowserOwner, resolveOwner } from '@/lib/devices';
import { getSession } from '@/lib/auth-server';
import { claimDeviceReports } from '@/lib/reports/store';
import { ownerRefusal, sameOrigin } from '@/lib/http';

export const runtime = 'nodejs';

/**
 * Move a device's anonymous reports onto the signed-in account, and stop their
 * retention clock — claiming is what keeps them (spec A4, A6).
 *
 * Both credentials are required, and that pairing is the security of it: the
 * session proves who the account is, the device credential proves the caller is
 * the device whose reports are moving. Either alone would let one of the two be
 * asserted rather than proven.
 *
 * The device credential arrives EITHER as an `Authorization` header — a native
 * client or the app MCP server — OR as this app's httpOnly cookie, which is the
 * only thing a browser on `/claim` can send. `DOS-cloud-sync` found that gap
 * building the page: as written, this route required a header no browser sets,
 * so the page it exists for could not call it. The cookie path is safe here and
 * nowhere else, because this is the one route that also requires a session and
 * applies `sameOrigin` (`lib/http.ts` names it by name).
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!sameOrigin(req)) return NextResponse.json({ error: 'Bad origin' }, { status: 403 });

  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });

  const header = await resolveOwner(req);
  const resolved = header.ok ? header : await resolveBrowserOwner();
  if (!resolved.ok) return ownerRefusal(resolved.status);

  // Moving the reports and recording the device on the account happen together
  // inside `claimDeviceReports`, in that order: if the second write fails the
  // reports are already safe and the claim is retried, rather than the account
  // reading as having claimed a device whose reports still carry an expiry.
  const claimed = await claimDeviceReports(resolved.owner, session.userId);

  return NextResponse.json({ ok: true, claimed }, { headers: { 'Cache-Control': 'no-store' } });
}
