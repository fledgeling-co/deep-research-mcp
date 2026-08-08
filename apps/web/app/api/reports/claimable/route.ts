import { NextResponse, type NextRequest } from 'next/server';
import { resolveBrowserOwner } from '@/lib/devices';
import { getSession } from '@/lib/auth-server';
import { listClaimableReports } from '@/lib/reports/store';
import { ownerRefusal, sameOrigin } from '@/lib/http';

export const runtime = 'nodejs';

/**
 * What a claim would actually move.
 *
 * The count is the button's number ("Claim all 14"), so it counts only reports
 * with no account on them — spec A9. A preview built from every report this
 * device has published would promise fourteen and claim nine on a second visit.
 *
 * Both credentials, exactly as the POST beside it: the session proves who the
 * account is, the device cookie proves the caller is the device whose reports
 * these are. Either alone would let one of the two be asserted rather than
 * proven, and this endpoint lists report titles — a device-only check would
 * make it a titles oracle for anyone who got a session.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!sameOrigin(req)) return NextResponse.json({ error: 'Bad origin' }, { status: 403 });

  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });

  const resolved = await resolveBrowserOwner();
  if (!resolved.ok) return ownerRefusal(resolved.status);

  const { reports, total } = await listClaimableReports(resolved.owner);
  return NextResponse.json(
    {
      total,
      reports: reports.map((r) => ({ slug: r.slug, title: r.title, publishedAt: r.publishedAt })),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
