import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { recipientFromAccount } from '@dossier/contract';
import { resolveOwner } from '@/lib/devices';
import { ownerRefusal } from '@/lib/http';
import { underLimit } from '@/lib/rate-limit';
import { isReportSlug } from '@/lib/reports/slug';
import { claimingAccountEmail } from '@/lib/reports/store';
import { buildReportBundle, sendReportBundle } from '@/lib/reports/export';

export const runtime = 'nodejs';

/** Archives per device per hour, matching the browser route's per-account cap. */
const EXPORTS_PER_DEVICE_PER_HOUR = 10;

/**
 * `.strict()` over an empty object: **any** field is a 400.
 *
 * This is the belt to the type's braces. `sendReportBundle` takes an
 * `ExportRecipient`, which no string is assignable to, so a `to` in the body
 * has no path to the `to:` field even if this schema were removed. Rejecting it
 * outright is still worth doing — a caller who sends `{"to": "…"}` and gets a
 * 200 has been told their address was honoured, and silence is the wrong answer
 * to a request the product will never satisfy (spec AC2).
 */
const bodySchema = z.object({}).strict();

/**
 * `POST /v1-style: /api/reports/<slug>/email` — the native clients' export.
 *
 * The iOS mock's `Zip by email` chip. Authenticated by device credential, so
 * `sameOrigin` does not apply: a cross-origin page cannot set `Authorization`
 * without a preflight we do not answer, which is the split `lib/http.ts`
 * records.
 *
 * Three things differ from the browser route, and each is deliberate:
 *
 * 1. **The report must be the device's own.** The owner is scoped into the
 *    query filter (CP §4 A01). A device credential is an owner credential and
 *    an owner action that is not owner-scoped is an IDOR waiting for its second
 *    endpoint.
 * 2. **The address is the claiming account's**, not the fleet's — see
 *    `claimingAccountEmail`.
 * 3. **An unclaimed device is `unaddressable`, with a 202.** The same shape
 *    `deliverBudgetNotice` uses, because a delivery system that silently
 *    reaches nobody is indistinguishable from one that works.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  const { slug } = await params;
  if (!isReportSlug(slug)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const resolved = await resolveOwner(req);
  if (!resolved.ok) return ownerRefusal(resolved.status);

  // Auth first, body second (CP §6.1). The body is optional; an absent or empty
  // one is the normal case, and only a body carrying fields is a refusal.
  const raw = await req.text();
  if (raw.trim().length > 0) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return NextResponse.json({ error: 'Malformed body' }, { status: 400 });
    }
    if (!bodySchema.safeParse(parsedJson).success) {
      return NextResponse.json(
        {
          error:
            'This endpoint takes no fields. An export is sent to the address on your own account and to no other address.',
        },
        { status: 400 },
      );
    }
  }

  if (
    !(await underLimit(
      `export:email:device:${resolved.owner.id}`,
      EXPORTS_PER_DEVICE_PER_HOUR,
      3600,
    ))
  ) {
    return NextResponse.json({ error: 'Hourly export limit reached' }, { status: 429 });
  }

  const recipient = recipientFromAccount({ email: await claimingAccountEmail(resolved.owner) });
  if (!recipient) {
    return NextResponse.json(
      {
        ok: false,
        unaddressable: true,
        reason:
          'No account has claimed this device, so there is no address to send to. Claim your reports to an account first.',
      },
      { status: 202, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const built = await buildReportBundle(slug, new Date(), resolved.owner);
  if (!built.ok) {
    switch (built.reason) {
      // A report this device does not own is answered exactly as one that never
      // existed. Distinguishing them would make this endpoint an ownership
      // oracle over the whole slug space, which is what `revokeReport` avoids by
      // the same means.
      case 'missing':
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      case 'revoked':
      case 'expired':
        return NextResponse.json({ error: `This report is ${built.reason}` }, { status: 410 });
      case 'unfetchable':
        return NextResponse.json({ error: 'Storage did not answer' }, { status: 502 });
      case 'too-large':
        return NextResponse.json(
          { error: 'The archive is above what mail will carry; use the download links' },
          { status: 413 },
        );
      default: {
        const _exhaustive: never = built.reason;
        return _exhaustive;
      }
    }
  }

  const sent = await sendReportBundle({ bundle: built.bundle, recipient });
  if (!sent.ok) return NextResponse.json({ error: 'Mail was not accepted' }, { status: 502 });

  return NextResponse.json(
    {
      ok: true,
      unaddressable: false,
      filename: built.bundle.filename,
      entries: built.bundle.entries,
      // The address is the caller's own by construction; echoing it lets a
      // client show "sent to …" without asking a second endpoint.
      to: recipient.address,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
