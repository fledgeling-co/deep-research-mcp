import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requestAdminCode } from '@/lib/auth-admin';
import { clientIp, sameOrigin } from '@/lib/http';

export const runtime = 'nodejs';

const bodySchema = z.object({ email: z.string().trim().toLowerCase().email() }).strict();

/**
 * Four things, in this order (CP §6.1): origin check, rate limit, validated
 * body, handler. The first two run before any store read, and the rate limit
 * lives inside `requestAdminCode` so its counter increments for every caller
 * rather than only for allowlisted ones — a counter that fires on one branch is
 * an account-enumeration oracle.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!sameOrigin(req)) return NextResponse.json({ error: 'Bad origin' }, { status: 403 });

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid body' }, { status: 400 });

  // Resend failures are swallowed rather than surfaced: a 502 on the
  // allowlisted branch and a 200 on the other is the oracle CP §6.1 describes.
  try {
    await requestAdminCode(parsed.data.email, clientIp(req));
  } catch {
    // Deliberately not logged with the address. What went wrong is visible in
    // the Resend dashboard; what must not vary is this response.
  }
  return NextResponse.json({ ok: true }); // identical response for non-admins
}
