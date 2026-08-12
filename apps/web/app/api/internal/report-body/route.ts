import { NextResponse, type NextRequest } from 'next/server';
import { clampReportText } from '@dossier/contract';
import {
  fetchArtifactText,
  isFresh,
  reportBodyRequestSchema,
  verifyReportBodyRequest,
} from '@/lib/reports/fleet-body';
import { loadFleetArtifact } from '@/lib/reports/store';

export const runtime = 'nodejs';

/**
 * The internal hop: `apps/api` authenticated a device, resolved its fleet, and
 * wants a report's text. This app owns the store and the blob.
 *
 * **A POST that reads**, and the reason is the signing scheme rather than the
 * semantics. The api→web HMAC covers the RAW REQUEST BODY (CP §4 A08, because
 * two JSON encoders order keys differently and a signature over a
 * re-serialisation fails intermittently). A GET has no body to sign, so reusing
 * the existing mechanism exactly — rather than inventing a second scheme for
 * query strings — means the query travels in a signed body.
 *
 * **The order below is the security property**, and it is the order
 * `internal/budget-notice/route.ts` already uses: signature, then freshness,
 * then parse, then load, then availability, and only then bytes. Nothing that
 * follows a step can run if that step refused.
 *
 * This route is never reachable by a browser or by a reader: it needs a secret
 * neither of them has. The device-facing surface is `apps/api`'s
 * `GET /v1/reports/:slug/body/:kind`, and the only public path to a body is
 * still `/r/<slug>/download/<kind>`, unchanged.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.INTERNAL_REPORT_SECRET;
  if (secret === undefined || secret.length === 0) {
    // Fails closed. An unset secret must never mean "skip the check" — that is
    // an unauthenticated read of every report in the product, one missing env
    // var away.
    return NextResponse.json({ error: 'Not configured' }, { status: 401 });
  }

  const signature = request.headers.get('x-dossier-signature');
  if (signature === null) return NextResponse.json({ error: 'Unsigned' }, { status: 401 });

  const raw = await request.text();
  if (!verifyReportBodyRequest(raw, secret, signature)) {
    return NextResponse.json({ error: 'Unsigned' }, { status: 401 });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Malformed' }, { status: 400 });
  }

  const parsed = reportBodyRequestSchema.safeParse(parsedJson);
  if (!parsed.success) return NextResponse.json({ error: 'Malformed' }, { status: 400 });

  // After the signature, because a request that is not signed has not earned an
  // answer about the clock either.
  if (!isFresh(parsed.data.issuedAt, Date.now())) {
    return NextResponse.json({ error: 'Stale' }, { status: 401 });
  }

  const { slug, kind, fleetId, maxChars } = parsed.data;
  const loaded = await loadFleetArtifact(slug, kind, fleetId, new Date());

  // A report in another fleet did not match the filter, so it is indistinguishable
  // here from a slug that never existed — which is the point. There is no branch
  // that could answer differently, because no row was fetched to compare.
  if (loaded === null) return NextResponse.json({ error: 'No such report' }, { status: 404 });

  if (!loaded.availability.readable) {
    // The state is named rather than collapsed into one sentence: a reader told
    // "expired" when a human actually withdrew it is being told the wrong thing,
    // which is the precedence `availabilityOf` exists to keep straight. The
    // bytes are never fetched on this path.
    return NextResponse.json(
      { error: 'No longer served', state: loaded.availability.state },
      { status: loaded.availability.status },
    );
  }

  if (loaded.url === null) {
    // Readable, but the artifact row carries no URL. `publishReport` requires
    // all three, so this is our data being wrong rather than the caller's
    // request — 404 rather than a 500 that pages somebody at 3am, and rather
    // than an empty 200 that would look to a reader like an empty report.
    return NextResponse.json({ error: 'No such report' }, { status: 404 });
  }

  const fetched = await fetchArtifactText(loaded.url);
  if (!fetched.ok) {
    // 502, not 404: the report exists and is readable, and we could not get it.
    // Collapsing those would have a client retrying an outage as though the
    // report were gone, or giving up on one that is fine.
    return NextResponse.json({ error: 'Could not read the artifact right now' }, { status: 502 });
  }

  // `@dossier/contract`'s clamp — the same one `dossier-app-mcp` applies — so a
  // report truncated at 40,000 characters through one client is not truncated
  // at some other length through the other.
  const clamped = clampReportText(fetched.text, maxChars ?? Number.NaN);

  return NextResponse.json(
    { kind, contentType: loaded.contentType, ...clamped },
    // No caching anywhere. A revoked report must stop being served the moment
    // it is revoked, and a cached body outlives the revocation.
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
