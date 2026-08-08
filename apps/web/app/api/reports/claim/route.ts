import { NextResponse, type NextRequest } from 'next/server';
import { authenticateDevice, markDeviceClaimed } from '@/lib/devices';
import { getSession } from '@/lib/auth-server';
import { claimDeviceReports } from '@/lib/reports/store';
import { sameOrigin } from '@/lib/http';

export const runtime = 'nodejs';

/**
 * Move a device's anonymous reports onto the signed-in account, and stop their
 * retention clock — claiming is what keeps them (spec A4, A6).
 *
 * Both credentials are required, and that pairing is the security of it: the
 * session proves who the account is, the device secret proves the caller is the
 * device whose reports are moving. Either alone would let one of the two be
 * asserted rather than proven.
 *
 * `DOS-cloud-sync` owns the `/claim` page; this endpoint is what it calls.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!sameOrigin(req)) return NextResponse.json({ error: 'Bad origin' }, { status: 403 });

  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });

  const device = await authenticateDevice(req);
  if (!device) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });

  const claimed = await claimDeviceReports(device.id, session.userId);
  // Marked after the reports move: if the second call fails, the reports are
  // already safe and the device is retried, rather than the device reading as
  // claimed while its reports still carry an expiry.
  await markDeviceClaimed(device.publicId, session.userId);

  return NextResponse.json({ ok: true, claimed }, { headers: { 'Cache-Control': 'no-store' } });
}
