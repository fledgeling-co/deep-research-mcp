import { NextResponse, type NextRequest } from 'next/server';
import { ApiError, fleetApi, readCredential } from '@/lib/fleet';
import { clientIp, registerDevice, registrationAllowed } from '@/lib/devices';

export const runtime = 'nodejs';

/**
 * BFF: the fleet.
 *
 * Session first, then the call (BP §24, BP §10). The browser never talks to
 * `apps/api` directly, so the device credential is attached server-side and is
 * never in reach of page JavaScript.
 */
export async function GET(): Promise<NextResponse> {
  const credential = await readCredential();
  if (credential === null) {
    return NextResponse.json({ error: 'This browser is not paired yet' }, { status: 401 });
  }

  try {
    return NextResponse.json(await fleetApi.fleet(credential));
  } catch (error) {
    return errorResponse(error);
  }
}

export function errorResponse(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    // The upstream body is not forwarded: it is written for a machine and can
    // carry internals. The surface renders its own sentence from the status.
    return NextResponse.json({ error: 'That did not work' }, { status: error.status });
  }
  return NextResponse.json({ error: 'That did not work' }, { status: 502 });
}

/**
 * Register an anonymous device.
 *
 * Unauthenticated by design — this is what makes an account an upgrade rather
 * than a precondition (APPS-00 § Storage). The cost of that is a free-record
 * faucet, so it is IP rate-limited; the limit is defence in depth rather than
 * the only guard, because the endpoints that actually spend money (Blob writes)
 * sit behind the credential this hands out and carry their own per-device
 * limit.
 *
 * `deviceSecret` is returned HERE AND NOWHERE ELSE. It is stored as an HMAC and
 * cannot be recovered; a client that loses it registers again.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!(await registrationAllowed(clientIp(req)))) {
    return NextResponse.json({ error: 'Too many registrations' }, { status: 429 });
  }
  const device = await registerDevice();
  return NextResponse.json(device, {
    status: 201,
    // A credential must never be cached by a proxy or a browser.
    headers: { 'Cache-Control': 'no-store' },
  });
}
