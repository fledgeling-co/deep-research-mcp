import { NextResponse, type NextRequest } from 'next/server';
import { createHash, timingSafeEqual } from 'node:crypto';
import { del } from '@vercel/blob';
import { blobGraceMs, sweepExpiredArtifacts } from '@/lib/reports/retention';

export const runtime = 'nodejs';

/**
 * The retention sweep, on Vercel Cron.
 *
 * An HTTP cron rather than an in-process timer because this app is serverless
 * and has no process to hold one, which is exactly the split BP §16 draws: the
 * persistent surface (`apps/api`) schedules in-process and the serverless one
 * gets a `CRON_SECRET` route. The outbox's sweeper is the other half of this
 * feature and is an `@Interval` for the same reason in reverse.
 *
 * ## What this route can and cannot do
 *
 * It deletes bytes. It cannot make an expired report readable or unreadable —
 * that is `availabilityOf` at read time, and this sweep is downstream of it
 * (`lib/reports/retention.ts`). It cannot delete a report record; there is no
 * code path here that could.
 *
 * ## It answers with four numbers and nothing else
 *
 * `DOS-delivery-observability` A12 asserts its operator view exposes no tenant
 * identifier by seeding a distinctive id and grepping the serialised response.
 * The same rule and the same test shape apply here: a slug is a capability —
 * `/r/<slug>` *is* the report — so the response carries counts and never names
 * what it swept.
 */

/** Bounded per CP §6.14: the first sweep after this ships meets the whole backlog. */
const SWEEP_LIMIT = 200;

/**
 * Constant-time compare over digests.
 *
 * Digests rather than the raw strings because `timingSafeEqual` throws on a
 * length mismatch, and that throw is itself the length oracle it exists to
 * avoid. Hashing first makes both sides 32 bytes whatever was sent.
 */
function secretMatches(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Vercel Cron issues a GET carrying `Authorization: Bearer $CRON_SECRET`.
 *
 * A GET that writes, which is unusual and is the platform's shape rather than a
 * choice. It is safe to repeat — the sweep is idempotent by construction, since
 * a deleted blob deletes again as a no-op and a swept report is excluded by its
 * own tombstone.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET;
  if (secret === undefined || secret.length === 0) {
    // Fails closed, for the reason `internal/report-body` does: an unset secret
    // must never mean "skip the check". Here that would be an unauthenticated
    // way to make the product delete its own storage.
    return NextResponse.json({ error: 'Not configured' }, { status: 401 });
  }

  // The `Bearer ` prefix is REQUIRED, not stripped-if-present. A `replace` that
  // leaves a bare secret intact accepts two shapes where the platform only ever
  // sends one, and a second accepted shape is a second thing to get right for
  // ever. Found by its own test rather than by review.
  const header = request.headers.get('authorization') ?? '';
  const presented = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  if (presented.length === 0 || !secretMatches(presented, secret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await sweepExpiredArtifacts({
      now: new Date(),
      limit: SWEEP_LIMIT,
      graceMs: blobGraceMs(),
      // `del` is idempotent, which is what makes a half-finished sweep safe to
      // run again — and it is checked rather than assumed. Vercel's SDK
      // reference (`/docs/vercel-blob/using-blob-sdk`, §`del()`): "A delete
      // action won't throw if the blob url doesn't exist."
      //
      // The whole crash story rests on that sentence. If `del` DID throw on a
      // missing blob, a report whose sweep died after its first delete could
      // never finish: every later sweep would fail on the blob already gone,
      // the tombstone would never be written, and it would retry for ever.
      deleteBlob: async (url: string) => {
        await del(url);
      },
    });

    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    // A sweep that cannot run is a cost problem, never a correctness one — every
    // expired report is already unreadable without it. So this reports a failure
    // and takes nothing else down with it, and the next cron tick tries again.
    return NextResponse.json({ error: 'Sweep failed' }, { status: 503 });
  }
}
