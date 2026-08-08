import { renderDocument } from '@/lib/reports/render';
import { isReportSlug } from '@/lib/reports/slug';
import { getSession } from '@/lib/auth-server';
import { underLimit } from '@/lib/rate-limit';
import { buildReportBundle, sendReportBundle } from '@/lib/reports/export';
import { recipientFromSession } from '@dossier/contract';
import {
  ExportResultDocument,
  UnavailableDocument,
  type ExportResult,
  type UnavailableReason,
} from '../document';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Archives per account per hour. Emailing is expensive and spam-shaped (CP §6.11). */
const EXPORTS_PER_USER_PER_HOUR = 10;

/**
 * The response CSP is the same deny-everything policy the page carries, minus
 * `form-action` — this document has no form on it — and it is never cached.
 * A result page is about one request by one reader.
 */
const CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function html(markup: string, status: number): Response {
  return new Response(markup, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    },
  });
}

async function result(slug: string, outcome: ExportResult, status: number): Promise<Response> {
  return html(await renderDocument(<ExportResultDocument slug={slug} result={outcome} />), status);
}

async function unavailable(reason: UnavailableReason, status: number): Promise<Response> {
  return html(await renderDocument(<UnavailableDocument reason={reason} />), status);
}

/**
 * Same-origin, per RFC 6454 semantics rather than `lib/http.ts`'s `sameOrigin`.
 *
 * That helper lets a MISSING `Origin` pass, because the routes it guards also
 * serve native clients that legitimately send none. This route is reachable
 * only from a form on our own page, and every browser sends `Origin` on a
 * cross-origin form POST — so here a missing header is not a native client, it
 * is a request that did not come from the page. Refusing it costs nothing.
 */
function fromOurOwnPage(req: Request): boolean {
  const origin = req.headers.get('origin');
  const host = req.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * `POST /r/<slug>/email` — the published page's `Zip by email` control.
 *
 * A form POST answered with a document, because the page it is submitted from
 * ships no JavaScript to the reader and that is worth keeping (spec §2.1).
 *
 * Order is CP §6.1's: origin, then session, then the rate limit keyed on the
 * authenticated user, then the work. Nothing reads the request body — the form
 * carries no fields, and the recipient comes from the session rather than from
 * anything the browser could put in it.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  if (!isReportSlug(slug)) return await unavailable('missing', 404);

  if (!fromOurOwnPage(req)) {
    return new Response('Bad origin', { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }

  const session = await getSession();
  // `sameSite: 'strict'` already means a cross-site POST carries no session
  // cookie, so a forged submission arrives here signed out and is answered with
  // the sign-in document rather than a send. The origin check above is the belt.
  const recipient = session ? recipientFromSession(session) : null;
  // Null covers both "no session" and "a session with no address on it". The
  // sentence the reader gets — there has to be an account to send it to —
  // is true of both.
  if (!recipient) return await result(slug, { outcome: 'sign-in' }, 401);

  if (!(await underLimit(`export:email:user:${session?.userId}`, EXPORTS_PER_USER_PER_HOUR, 3600))) {
    return await result(slug, { outcome: 'rate-limited' }, 429);
  }

  const built = await buildReportBundle(slug, new Date());
  if (!built.ok) {
    switch (built.reason) {
      case 'missing':
        return await unavailable('missing', 404);
      case 'revoked':
        return await unavailable('revoked', 410);
      case 'expired':
        return await unavailable('expired', 410);
      case 'unfetchable':
        return await unavailable('unfetchable', 502);
      case 'too-large':
        return await result(slug, { outcome: 'too-large' }, 413);
      default: {
        const _exhaustive: never = built.reason;
        return _exhaustive;
      }
    }
  }

  const sent = await sendReportBundle({ bundle: built.bundle, recipient });
  if (!sent.ok) return await result(slug, { outcome: 'send-failed' }, 502);

  return await result(slug, { outcome: 'sent', address: recipient.address }, 200);
}
