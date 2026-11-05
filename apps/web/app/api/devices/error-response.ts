import { NextResponse } from 'next/server';
import { ApiError } from '@/lib/fleet';

/**
 * Shared by the fleet BFF routes. It lives outside `route.ts` because a Next
 * route module may export only its handlers and route config; the webpack
 * build's route type check rejects any other export.
 */
export function errorResponse(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    // The upstream body is not forwarded: it is written for a machine and can
    // carry internals. The surface renders its own sentence from the status.
    return NextResponse.json({ error: 'That did not work' }, { status: error.status });
  }
  return NextResponse.json({ error: 'That did not work' }, { status: 502 });
}
