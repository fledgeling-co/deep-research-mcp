import { NextResponse } from 'next/server';
import { fleetApi, readCredential } from '@/lib/fleet';
import { errorResponse } from './error-response';

/**
 * BFF: the fleet.
 *
 * Session first, then the call (BP §24, BP §10). The browser never talks to
 * `apps/api` directly, so the device credential is attached server-side and is
 * never in reach of page JavaScript.
 *
 * This route once also carried a `POST` that registered a second, anonymous
 * kind of device for report ownership. ORCHESTRATOR.md § ARBITRATION removed
 * it: `packages/contract` owns the device vocabulary, and a report is owned by
 * a device paired through `apps/api` like every other. A publisher that needs
 * an identity pairs; it does not register a parallel one here.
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
