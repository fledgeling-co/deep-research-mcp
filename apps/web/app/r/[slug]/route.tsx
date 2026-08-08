import { renderDocument } from '@/lib/reports/render';
import { isReportSlug } from '@/lib/reports/slug';
import { loadReportForPage } from '@/lib/reports/store';
import { fetchArtifactText } from '@/lib/reports/blob';
import { renderReportMarkdown } from '@/lib/reports/markdown';
import { ReportDocument, UnavailableDocument, type UnavailableReason } from './document';

export const runtime = 'nodejs';
// A published report's content is fixed once published, but its AVAILABILITY is
// not — revocation has to reach readers. So the response is never statically
// generated at build time.
export const dynamic = 'force-dynamic';

/**
 * The one surface in this product that serves attacker-influenceable content to
 * strangers on our origin, so the policy is deny-by-default and everything the
 * page actually needs is named.
 *
 * `script-src` is absent, which under `default-src 'none'` means NO script can
 * run here at all — the belt to spec A2's braces. `img-src` deliberately omits
 * remote hosts: an image in an uploaded report would otherwise make every
 * reader's browser call a host the report's author chose, which is a tracking
 * pixel with extra steps. A blocked image is a visible, honest failure; a
 * loaded one is a silent beacon.
 */
const CSP = [
  "default-src 'none'",
  // No third-party origin. The type is served from this origin as
  // content-hashed woff2 (DOS-typefaces); before that, rendering a report meant
  // handing every reader's IP to Google and widening this policy by two hosts.
  "style-src 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  // `'self'`, not `'none'`: the zip-by-email control is a form POST to
  // `/r/<slug>/email` on this origin, because a page that serves no JavaScript
  // cannot use a fetch button (DOS-exports spec §2.1). `'self'` permits our own
  // origin and nothing else, so an uploaded report still cannot post a reader
  // anywhere its author chose.
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function html(markup: string, status: number, cacheControl: string): Response {
  return new Response(markup, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': cacheControl,
    },
  });
}

async function unavailable(
  reason: UnavailableReason,
  status: number,
  dates: { publishedAt?: Date | null; revokedAt?: Date | null; expiresAt?: Date | null } = {},
): Promise<Response> {
  const markup = await renderDocument(<UnavailableDocument reason={reason} {...dates} />);
  return html(markup, status, 'no-store');
}

/**
 * `GET /r/<slug>` — the published report.
 *
 * A Route Handler rather than an App Router page (plan A11), for the three
 * things a page cannot do: return 404, 410 and 200 as three distinct meanings;
 * carry a per-response CSP; and ship zero client JavaScript to the reader of a
 * static document.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  // A malformed slug is indistinguishable from a slug that was never issued,
  // and is answered identically — it never reaches the database.
  if (!isReportSlug(slug)) return await unavailable('missing', 404);

  const loaded = await loadReportForPage(slug, new Date());
  if (!loaded) return await unavailable('missing', 404);

  const { report, availability, distilledUrl } = loaded;
  if (!availability.readable) {
    // 410, not 404: the reader is told a human withdrew it, or that it aged out,
    // rather than that it never existed (AC6).
    return await unavailable(availability.state === 'revoked' ? 'revoked' : 'expired', availability.status, {
      publishedAt: report.publishedAt,
      revokedAt: report.revokedAt,
      expiresAt: report.expiresAt,
    });
  }

  const markdown = distilledUrl ? await fetchArtifactText(distilledUrl) : null;
  if (markdown === null) {
    // The report is published and not withdrawn; storage did not answer. Saying
    // "no report here" would be a lie that a reader might act on by discarding
    // the link, so this state gets its own sentence and a 502.
    return await unavailable('unfetchable', 502);
  }

  return html(
    await renderDocument(<ReportDocument report={report} proseHtml={renderReportMarkdown(markdown)} />),
    200,
    // The browser revalidates every time so a withdrawal reaches a returning
    // reader at once; a shared CDN may hold it for a minute. Anything longer
    // would make revocation feel broken, which is worse than the extra hits.
    'public, max-age=0, s-maxage=60, stale-while-revalidate=60',
  );
}
