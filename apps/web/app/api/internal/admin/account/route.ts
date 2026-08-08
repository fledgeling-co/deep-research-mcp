import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { lookupAccountByEmail, verifyAdminSignature } from '@/lib/admin-hop';

export const runtime = 'nodejs';

/**
 * The internal hop: the support console asks who owns this email.
 *
 * **Signature before parse** (CP §4 A08). The raw text is read rather than
 * `request.json()` so the HMAC covers the exact bytes that were signed — two
 * JSON encoders order keys differently, and a signature over a
 * re-serialisation fails intermittently.
 *
 * This route is a directory lookup on personal data, so it is authenticated by
 * a secret that only the admin app holds and it is deliberately narrow: one
 * input, one account, a projected shape. It cannot list, it cannot search by
 * prefix, and it returns nothing about a report beyond how many there are —
 * a console that could read report contents would be a different feature with a
 * different privacy story.
 */
const lookupSchema = z
  .object({
    email: z.string().min(3).max(320).email(),
    /** The acting admin, carried so this app can log the read if it ever needs to. */
    actor: z.string().min(3).max(320).email(),
  })
  .strict();

export async function POST(request: NextRequest): Promise<NextResponse> {
  const signature = request.headers.get('x-dossier-admin-signature');
  if (signature === null) {
    return NextResponse.json({ error: 'Unsigned' }, { status: 401 });
  }

  // Auth before body parsing (CP §6.1): `request.text()` materialises the
  // payload, and an unauthenticated caller must not be able to make this
  // function read megabytes before the 401 fires.
  const raw = await request.text();
  if (!verifyAdminSignature(raw, signature)) {
    return NextResponse.json({ error: 'Unsigned' }, { status: 401 });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Malformed' }, { status: 400 });
  }

  const parsed = lookupSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Malformed' }, { status: 400 });
  }

  return NextResponse.json(await lookupAccountByEmail(parsed.data.email));
}
