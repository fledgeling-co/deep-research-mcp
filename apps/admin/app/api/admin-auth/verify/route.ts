import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { verifyAdminCode } from '@/lib/auth-admin';
import { clientIp, sameOrigin } from '@/lib/http';

export const runtime = 'nodejs';

const bodySchema = z
  .object({ email: z.string().trim().toLowerCase().email(), code: z.string().regex(/^\d{6}$/) })
  .strict();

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

  const ok = await verifyAdminCode(parsed.data.email, parsed.data.code, clientIp(req));
  // One message for a wrong code, an expired code, an exhausted attempt budget
  // and an address that is not an admin. Distinguishing them tells an attacker
  // which of the four they hit.
  if (!ok) return NextResponse.json({ error: 'Invalid or expired code' }, { status: 401 });
  return NextResponse.json({ ok: true });
}
