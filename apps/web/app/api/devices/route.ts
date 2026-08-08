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
 * Unauthenticated by design: storing reports against a device rather than a
 * user is what makes an account an upgrade rather than a precondition
 * (APPS-00 § Storage). The secret is returned exactly once and is not
 * retrievable afterwards, so the response is explicitly uncacheable.
 *
 * The IP limit is defence in depth (CP §6.4 — `x-forwarded-for` is
 * attacker-controlled off Vercel's edge). What it protects is cheap: an empty
 * device record. Everything that costs money sits behind the credential this
 * hands out and carries its own per-device limit.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!(await registrationAllowed(clientIp(req)))) {
    return NextResponse.json({ error: 'Too many registrations' }, { status: 429 });
  }
  const device = await registerDevice();
  return NextResponse.json(device, {
    status: 201,
    headers: { 'Cache-Control': 'no-store' },
  });
}
