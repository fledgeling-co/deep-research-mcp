/* eslint-disable @next/next/no-html-link-for-pages --
   These components are rendered to a STRING by a Route Handler (plan A11), not
   mounted in the App Router tree. `<Link>` needs a router that does not exist
   here and exists to add client-side navigation, which is the one thing this
   surface deliberately does not ship: a reader of a static document gets no
   JavaScript at all, and the response's own `default-src 'none'` CSP would
   block it if it did. A plain `<a>` is the correct element, not a shortcut. */
import type { ReactElement } from 'react';
import type { SafeReportHtml } from '@/lib/reports/markdown';
import type { PublicReport } from '@/lib/reports/store';
import { FONT_FACE_CSS, FONT_PRELOADS } from '@/lib/fonts.generated';
import { reportStyles } from './styles';

// The published report page, authored as components rendered to a string by the
// route (see the plan's A11). Nothing here is a Client Component and no
// JavaScript is served: the page is a document with links on it.

function longDate(d: Date): string {
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function shortDate(d: Date): string {
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function Shell({
  title,
  noindex,
  children,
}: {
  title: string;
  noindex: boolean;
  children: React.ReactNode;
}): ReactElement {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        {/* The slug IS the access control, so a search index would remove it
            rather than weaken it. Recorded at
            docs/decisions/DR-0002-report-pages-are-noindex.md; the header half
            of the same decision is in next.config.ts, for the download routes
            that cannot carry a meta tag. */}
        {noindex ? <meta name="robots" content="noindex" /> : null}
        {/*
          Self-hosted, and on this page that is a privacy property rather than a
          performance one. A published report URL is a capability handed to
          whoever the author chose; loading its type from fonts.gstatic.com put
          every one of those readers' IPs in front of Google in order to render
          our own brand. It also forced the strictest CSP in the product — this
          page's `default-src 'none'` — to name two origins we do not control.
          Now it names `'self'` and nothing else.
        */}
        {FONT_PRELOADS.map((href) => (
          <link key={href} rel="preload" as="font" type="font/woff2" href={href} crossOrigin="" />
        ))}
        <style dangerouslySetInnerHTML={{ __html: FONT_FACE_CSS }} />
        <style dangerouslySetInnerHTML={{ __html: reportStyles }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

function Footer(): ReactElement {
  return (
    <div className="footer">
      <span className="wordmark">dossier.</span>
      <a className="lab" href="/" style={{ textDecoration: 'none' }}>
        About Dossier
      </a>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The published report
// ---------------------------------------------------------------------------

const DOWNLOADS = [
  { kind: 'source', label: 'Source .md' },
  { kind: 'distilled', label: 'Distilled .md' },
  { kind: 'html', label: '.html' },
] as const;

export function ReportDocument({
  report,
  proseHtml,
}: {
  report: PublicReport;
  /**
   * Branded, so this prop cannot be satisfied by report text, by an uploaded
   * HTML artifact, or by any other string — only by the output of
   * `renderReportMarkdown`. The brand is what turns A2 from a rule someone has
   * to remember into one the compiler enforces.
   */
  proseHtml: SafeReportHtml;
}): ReactElement {
  const panelSegment = report.panel.length > 0 ? ` · panel of ${report.panel.length}` : '';

  return (
    /*
      Noindex, deliberately. AC4 makes unguessability an acceptance criterion and
      the 128-bit slug IS this page's access control, so letting a crawler index
      one turns "readable by whoever was given the link" into "readable by
      everyone who searches" — a different product from the one specified.
      Publicly READABLE with no session (AC1) and publicly DISCOVERABLE are not
      the same property, and only the first was asked for. One prop to reverse if
      the owner wants report pages in search results.
    */
    <Shell title={`${report.title} — Dossier report`} noindex>
      <div className="sheet">
        <div className="masthead">
          <span className="lab">
            {`Dossier report · ${longDate(report.publishedAt)}${panelSegment}`}
          </span>
          <span className="downloads">
            {DOWNLOADS.map((d) => (
              <a key={d.kind} className="btn" href={`/r/${report.slug}/download/${d.kind}`}>
                {d.label}
              </a>
            ))}
            {/*
              A form, not a fetch. This page ships no JavaScript to the reader —
              its own CSP has no `script-src` under `default-src 'none'` — and
              that is a property worth keeping for a document a stranger opens.
              The POST is answered with another document, in the same visual
              language as the four unavailable states below. The response's
              `form-action 'self'` is what permits this submission and nothing
              wider.
            */}
            <form className="export" method="post" action={`/r/${report.slug}/email`}>
              <button className="btn" type="submit">
                Zip by email
              </button>
            </form>
          </span>
        </div>

        <div className="columns">
          <div>
            <h1 className="title">{report.title}</h1>
            <p className="standfirst">{report.summary}</p>
            {/*
              The prose is markdown-it output, generated with `html: false`, so
              embedded HTML in the source is ESCAPED rather than passed through
              and link schemes are validated (spec A2, CP §4 A03). This is not a
              sanitiser applied after the fact — it is a generator that never
              emits untrusted markup in the first place. The uploaded HTML
              artifact is never rendered here at any point; it downloads as a
              sandboxed attachment. The response's own
              `Content-Security-Policy: default-src 'none'` is the second lock.
            */}
            <div className="read" dangerouslySetInnerHTML={{ __html: proseHtml }} />
          </div>

          <aside className="rail">
            <span className="lab">
              {report.domainCount > 0
                ? `Sources · ${report.domainCount} domains`
                : `Sources · ${report.sourceCount}`}
            </span>
            {report.sources.map((s) => (
              <div className="source" key={s.n}>
                <span className="n">{String(s.n).padStart(2, '0')}</span>
                <span>
                  {s.label}
                  <br />
                  <span className={s.live ? 'chip chip-ok' : 'chip'}>
                    {s.live ? 'Live' : s.kind}
                  </span>
                </span>
              </div>
            ))}
            {/*
              AC5. The caveat is stated on the page, not implied — and the first
              sentence only appears when there is a real date to put in it,
              because claiming a dereference that never happened would be the
              exact dishonesty the caveat exists to prevent.
            */}
            <p className="caveat">
              {report.citationsCheckedAt
                ? `Every citation on this page was dereferenced on ${shortDate(report.citationsCheckedAt)}. `
                : ''}
              “Live” means the URL resolves — not that the source supports the claim.
            </p>
          </aside>
        </div>

        <Footer />
      </div>
    </Shell>
  );
}

// ---------------------------------------------------------------------------
// What the reader gets back after asking for the zip
// ---------------------------------------------------------------------------

export type ExportResult =
  | { outcome: 'sent'; address: string }
  | { outcome: 'sign-in' }
  | { outcome: 'rate-limited' }
  | { outcome: 'send-failed' }
  | { outcome: 'too-large' };

/**
 * The answer to the form POST, as a document.
 *
 * Five outcomes, each named rather than collapsed — the same discipline the
 * four unavailable states apply, and for the same reason: a reader who is told
 * one generic failure learns that the product is broken, while a reader told
 * "sign in first" knows what to do next.
 *
 * No red fill on this viewport. A result is a statement, not a call to action.
 * The address is printed back because it is the reader's own and because the
 * only interesting question about an export is where it went.
 */
export function ExportResultDocument({
  slug,
  result,
}: {
  slug: string;
  result: ExportResult;
}): ReactElement {
  let chip: ReactElement | null = null;
  let headline: string;
  let body: string;
  let status: string;

  switch (result.outcome) {
    case 'sent':
      chip = <span className="chip chip-ok">Sent</span>;
      headline = 'The archive is on its way';
      body = `It went to ${result.address}, which is the address on your account and the only address a Dossier export can go to. Inside: the report as HTML, the source markdown, the distilled markdown, and the source registry.`;
      status = 'HTTP 200 · four files, one archive';
      break;
    case 'sign-in':
      headline = 'Sign in to email yourself a copy';
      body =
        'An export goes to the address on your own account and never to one typed into a form, so there has to be an account to send it to. The three download buttons on the report need no account at all.';
      status = 'HTTP 401 · no session on this request';
      break;
    case 'rate-limited':
      headline = 'That is enough archives for now';
      body =
        'Emailing is capped per account per hour. The downloads on the report page are not capped — they are the same files, one at a time.';
      status = 'HTTP 429 · hourly export limit reached';
      break;
    case 'too-large':
      headline = 'This report is too large to email';
      body =
        'The archive came out above what mail will carry. The three downloads on the report page are the same content and have no such ceiling.';
      status = 'HTTP 413 · archive above the mail ceiling';
      break;
    case 'send-failed':
    default:
      headline = 'The archive was built but could not be sent';
      body =
        'The report is fine and the files are intact — the mail provider did not accept the message. Trying again in a moment usually resolves it.';
      status = 'HTTP 502 · mail was not accepted';
      break;
  }

  return (
    <Shell title="Dossier report — export" noindex>
      <div className="sheet">
        <div className="notice">
          <span className="lab">Dossier report</span>
          {chip}
          <h1>{headline}</h1>
          <p>{body}</p>
          <p className="status">{status}</p>
          <a className="btn" href={`/r/${slug}`}>
            Back to the report
          </a>
        </div>
      </div>
    </Shell>
  );
}

// ---------------------------------------------------------------------------
// The four ways it can fail to resolve
// ---------------------------------------------------------------------------

export type UnavailableReason = 'missing' | 'revoked' | 'expired' | 'unfetchable';

/**
 * Each state names which one it is rather than collapsing to a generic 404.
 * A link that fails identically whether it never existed, was withdrawn, or
 * expired teaches the reader that the product is broken.
 *
 * The download controls are absent on all four — a withdrawn report withdraws
 * its files with it — and there is no red fill on this viewport, because an
 * unavailable report is a statement, not a call to action.
 */
export function UnavailableDocument({
  reason,
  publishedAt,
  revokedAt,
  expiresAt,
}: {
  reason: UnavailableReason;
  publishedAt?: Date | null;
  revokedAt?: Date | null;
  expiresAt?: Date | null;
}): ReactElement {
  let chip: ReactElement | null = null;
  let headline: string;
  let body: string;
  let status: string;

  switch (reason) {
    case 'revoked':
      chip = <span className="chip chip-warn">Unpublished</span>;
      headline = 'This report is no longer published';
      body = `Whoever published it withdrew it${
        revokedAt ? ` on ${longDate(revokedAt)}` : ''
      }. The downloads are withdrawn with the page — a link that was shared before then no longer resolves to the file.`;
      status = `HTTP 410 · ${publishedAt ? `published ${shortDate(publishedAt)} · ` : ''}${
        revokedAt ? `withdrawn ${shortDate(revokedAt)}` : 'withdrawn'
      }`;
      break;
    case 'expired':
      chip = <span className="chip">Expired</span>;
      headline = 'This report has passed its retention window';
      body =
        'It was published without an account, and reports kept that way are held for a stated period rather than for ever. Claiming reports to an account is what keeps them.';
      status = `HTTP 410 · expired${expiresAt ? ` ${shortDate(expiresAt)}` : ''}`;
      break;
    case 'unfetchable':
      chip = <span className="chip">Temporarily unavailable</span>;
      headline = 'This report could not be loaded';
      body =
        'The report is published and has not been withdrawn — its stored text could not be fetched just now. Trying again in a moment usually resolves it.';
      status = 'HTTP 502 · storage did not answer';
      break;
    case 'missing':
    default:
      headline = 'No report at this address';
      body =
        'Report links are long and unguessable, so a wrong character reads as a different report rather than a typo. Check the link you were given.';
      status = 'HTTP 404 · nothing was ever published here';
      break;
  }

  return (
    <Shell title="Dossier report" noindex>
      <div className="sheet">
        <div className="notice">
          <span className="lab">Dossier report</span>
          {chip}
          <h1>{headline}</h1>
          <p>{body}</p>
          <p className="status">{status}</p>
          <a className="btn" href="/">
            About Dossier
          </a>
        </div>
      </div>
    </Shell>
  );
}
