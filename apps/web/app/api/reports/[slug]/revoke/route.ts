import { NextResponse, type NextRequest } from 'next/server';
import { authenticateDevice } from '@/lib/devices';
import { isReportSlug } from '@/lib/reports/slug';
import { revokeReport } from '@/lib/reports/store';

export const runtime = 'nodejs';

/**
 * Withdraw a published report (spec A5).
 *
 * The answer is deliberately the same whether the slug belongs to another
 * device or does not exist: `revokeReport` puts the deviceId in the query
 * filter, so neither case matches and both get 404. A distinct 403 would tell a
 * caller which slugs are real, which is the enumeration oracle the 128-bit slug
 * exists to prevent (CP §4 A07).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  const device = await authenticateDevice(req);
  if (!device) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });

  const { slug } = await params;
  if (!isReportSlug(slug)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const revoked = await revokeReport(device.id, slug);
  if (!revoked) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  return NextResponse.json({ ok: true, slug }, { headers: { 'Cache-Control': 'no-store' } });
}
