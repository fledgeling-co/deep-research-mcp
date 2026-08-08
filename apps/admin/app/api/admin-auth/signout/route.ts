import { NextResponse, type NextRequest } from 'next/server';
import { clearAdminSession } from '@/lib/auth-admin';
import { sameOrigin } from '@/lib/http';

export const runtime = 'nodejs';

export async function POST(req: NextRequest): Promise<NextResponse> {
  // Signing somebody out is a low-harm CSRF target, but it is still a
  // state-mutating cookie-authenticated POST and the rule does not have
  // exceptions for the mild cases (CP §6.2).
  if (!sameOrigin(req)) return NextResponse.json({ error: 'Bad origin' }, { status: 403 });
  await clearAdminSession();
  return NextResponse.json({ ok: true });
}
