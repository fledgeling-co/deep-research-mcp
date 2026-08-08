import { renderDocument } from '@/lib/reports/render';
import { isReportSlug } from '@/lib/reports/slug';
import { isArtifactKind, downloadFilename } from '@/lib/reports/artifacts';
import { loadArtifact } from '@/lib/reports/store';
import { fetchArtifact } from '@/lib/reports/blob';
import { UnavailableDocument, type UnavailableReason } from '../../document';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The bytes are proxied through the app rather than redirected to (spec A3).
 *
 * A Vercel Blob public URL is permanent and cannot be withdrawn, so a redirect
 * would make revocation cosmetic: the page would 410 while the file stayed live
 * for anyone who had saved the URL it pointed at. Proxying costs bandwidth and
 * buys a withdrawal that is actually a withdrawal.
 */
async function unavailable(reason: UnavailableReason, status: number, dates = {}): Promise<Response> {
  return new Response(await renderDocument(<UnavailableDocument reason={reason} {...dates} />), {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * `GET /r/<slug>/download/<kind>` — one artifact, as a file.
 *
 * Runs the SAME availability decision the page runs, which is the point of
 * `availabilityOf` existing at all: a withdrawn report that 410s on the page and
 * still streams its bytes here is precisely the split-brain that CP §4 A01's
 * one-mandatory-loader rule exists to prevent (AC6).
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string; kind: string }> },
): Promise<Response> {
  const { slug, kind } = await params;
  if (!isReportSlug(slug) || !isArtifactKind(kind)) return await unavailable('missing', 404);

  const loaded = await loadArtifact(slug, kind, new Date());
  if (!loaded) return await unavailable('missing', 404);

  if (!loaded.availability.readable) {
    return await unavailable(
      loaded.availability.state === 'revoked' ? 'revoked' : 'expired',
      loaded.availability.status,
    );
  }
  if (!loaded.url) return await unavailable('unfetchable', 502);

  const artifact = await fetchArtifact(loaded.url);
  if (!artifact) return await unavailable('unfetchable', 502);

  const headers = new Headers({
    'Content-Type': loaded.contentType,
    // ASCII-only, built from a slug that passed the slug guard and a kind from a
    // closed set, so no caller-controlled string reaches this header (AC2).
    'Content-Disposition': `attachment; filename="${downloadFilename(slug, kind)}"`,
    // The HTML artifact is client-generated and untrusted (spec A2). Attachment
    // plus nosniff means the browser saves it; `sandbox` means that even a
    // direct navigation cannot let it act as our origin — no script, no forms,
    // no same-origin privileges.
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=60',
  });
  if (artifact.size !== null) headers.set('Content-Length', String(artifact.size));

  return new Response(artifact.body, { status: 200, headers });
}
