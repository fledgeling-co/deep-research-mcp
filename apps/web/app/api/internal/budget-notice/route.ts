import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { deliverBudgetNotice, verifyNoticeSignature } from '@/lib/budget-notices';

export const runtime = 'nodejs';

/**
 * The internal hop: `apps/api` decided a budget notice is owed, this app sends it.
 *
 * **Signature before parse** (CP §4 A08). A route that sends email on request
 * is a spam relay unless the caller is authenticated, and this one also takes a
 * fleet id it would otherwise let anyone choose. The raw text is read rather
 * than `request.json()` so the HMAC covers the exact bytes that were signed.
 */
const noticeSchema = z
  .object({
    fleetId: z.string().min(1).max(64),
    provider: z.string().min(1).max(32),
    kind: z.enum(['warn', 'breach']),
    title: z.string().min(1).max(200),
    body: z.string().min(1).max(500),
    /**
     * The account `apps/api` resolved this fleet to, when the fleet is attached
     * to one.
     *
     * Trusted because the signature is: the whole body is HMAC'd with
     * `INTERNAL_NOTIFY_SECRET` and verified above before it is parsed, so this
     * field is as authenticated as `fleetId` already was. A caller who could
     * choose an account here could already choose a fleet.
     */
    accountId: z.string().min(1).max(128).optional(),
  })
  .strict();

export async function POST(request: NextRequest): Promise<NextResponse> {
  const signature = request.headers.get('x-dossier-signature');
  if (signature === null) {
    return NextResponse.json({ error: 'Unsigned' }, { status: 401 });
  }

  const raw = await request.text();
  if (!verifyNoticeSignature(raw, signature)) {
    return NextResponse.json({ error: 'Unsigned' }, { status: 401 });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Malformed' }, { status: 400 });
  }

  const parsed = noticeSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Malformed' }, { status: 400 });
  }

  const result = await deliverBudgetNotice(parsed.data);
  // 202 with `unaddressable: true` rather than 200: the API's latch is already
  // set either way, and a caller reading this needs to be able to tell "sent"
  // from "there was nobody to send to".
  return NextResponse.json(result, { status: result.unaddressable ? 202 : 200 });
}
