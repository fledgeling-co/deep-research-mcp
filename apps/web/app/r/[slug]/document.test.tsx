import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ExportResultDocument,
  ReportDocument,
  UnavailableDocument,
  type ExportResult,
  type UnavailableReason,
} from './document';
import type { PublicReport } from '@/lib/reports/store';
import { renderReportMarkdown } from '@/lib/reports/markdown';

// The design contract, asserted against the markup the reader actually receives.
// DESIGN.md is authoritative on pixels and the mock's "Published report page"
// frame is authoritative on behaviour; these are the parts of both that a
// machine can check.

const SLUG = 'AbCdEfGhIjKlMnOpQrStUv';

const report: PublicReport = {
  slug: SLUG,
  title: 'Vector DB memory claims, vendor by vendor',
  summary:
    'Five vendors publish memory figures at 10M vectors; two are corroborated outside their own documentation.',
  panel: ['gemini', 'perplexity', 'openai', 'xai', 'claude'],
  sourceCount: 41,
  domainCount: 23,
  citationsCheckedAt: new Date('2026-08-08T00:00:00Z'),
  sources: [
    { n: 4, label: 'ANN-benchmarks', kind: 'benchmark', live: true },
    { n: 7, label: 'Vendor documentation', kind: 'Primary · self', live: false },
    { n: 11, label: 'VLDB 2025', kind: 'paper', live: true },
  ],
  status: 'published',
  publishedAt: new Date('2026-08-08T09:00:00Z'),
  revokedAt: null,
  expiresAt: new Date('2027-02-04T09:00:00Z'),
};

const renderReport = (overrides: Partial<PublicReport> = {}, markdown = 'Body prose.'): string =>
  renderToStaticMarkup(
    <ReportDocument
      report={{ ...report, ...overrides }}
      proseHtml={renderReportMarkdown(markdown)}
    />,
  );

const renderUnavailable = (
  reason: UnavailableReason,
  dates: { publishedAt?: Date; revokedAt?: Date; expiresAt?: Date } = {},
): string => renderToStaticMarkup(<UnavailableDocument reason={reason} {...dates} />);

describe('the published report document', () => {
  it('states the citation caveat on the page rather than implying it (AC5)', () => {
    const html = renderReport();
    expect(html).toContain('means the URL resolves');
    expect(html).toContain('not that the source supports the claim');
  });

  it('dates the dereference when there is a date, and claims nothing when there is not', () => {
    expect(renderReport()).toContain('dereferenced on 8 Aug 2026');
    // Claiming a dereference that never happened would be the exact dishonesty
    // the caveat exists to prevent.
    expect(renderReport({ citationsCheckedAt: null })).not.toContain('dereferenced on');
  });

  it('offers source and distilled as two distinct download links (AC2)', () => {
    const html = renderReport();
    expect(html).toContain(`/r/${SLUG}/download/source`);
    expect(html).toContain(`/r/${SLUG}/download/distilled`);
    expect(html).toContain(`/r/${SLUG}/download/html`);
    expect(html).toContain('Source .md');
    expect(html).toContain('Distilled .md');
  });

  it('never exposes a blob pathname or a blob URL to the reader (AC4)', () => {
    const html = renderReport();
    expect(html).not.toContain('blob.vercel-storage.com');
    expect(html).not.toContain('reports/');
  });

  it('makes Zip by email a working form POST, and drops the deferred sentence', () => {
    const html = renderReport();
    expect(html).toContain('Zip by email');
    // DOS-reports shipped this control visible-and-disabled with its reason
    // stated. DOS-exports is that reason arriving, so the disabled state and
    // the sentence that explained it both go — leaving either would be the lie
    // in the other direction.
    expect(html).not.toContain('aria-disabled="true"');
    expect(html).not.toContain('class="deferred"');
    expect(html).not.toContain('arrives with exports');
    expect(html).toContain(`action="/r/${SLUG}/email"`);
    expect(html).toContain('method="post"');
    // A form rather than a fetch button: this page serves no JavaScript, and
    // the sibling test below holds the whole document to that.
    expect(html).not.toContain('onclick');
  });

  it('spends no proof-red fill on this viewport (AC9)', () => {
    const html = renderReport();
    // The report page's accent budget is spent by not spending it. Red survives
    // only as the focus ring in the stylesheet, which is an outline, not a fill.
    expect(html).not.toMatch(/background:\s*var\(--proof\)/);
    expect(html).not.toContain('btn-red');
  });

  it('is a hard-edged document, as §10 Web permits and §4 otherwise forbids', () => {
    const html = renderReport();
    expect(html).toContain('border-radius: 0');
    // Nothing on this page carries the app chrome's soft radii.
    expect(html).not.toMatch(/border-radius:\s*(?:8|10|14|18|22)px/);
  });

  it('sets the reading register serif at 68ch and the chrome grotesk (§3)', () => {
    const html = renderReport();
    expect(html).toMatch(/\.read\s*\{[^}]*font-family:\s*var\(--reading\)/);
    expect(html).toMatch(/max-width:\s*68ch/);
    expect(html).toMatch(/--reading:\s*"Newsreader"/);
    expect(html).toMatch(/--sans:\s*"Bricolage Grotesque"/);
  });

  it('uses --info for provenance and nothing else', () => {
    const html = renderReport();
    // The citation numerals in the rail.
    expect(html).toMatch(/\.source \.n\s*\{[^}]*color:\s*var\(--info\)/);
    // Never a run status, a success or a CTA — there are none of those on a
    // document, so --info must not appear on a button either.
    expect(html).not.toMatch(/\.btn\s*\{[^}]*var\(--info\)/);
  });

  it('carries the mock header line: report, date, panel size', () => {
    expect(renderReport()).toContain('Dossier report · 8 August 2026 · panel of 5');
  });

  it('drops the panel segment rather than claiming a panel of nothing', () => {
    const html = renderReport({ panel: [] });
    expect(html).toContain('Dossier report · 8 August 2026');
    expect(html).not.toContain('panel of');
  });

  it('counts sources in independent domains, per the rail label', () => {
    expect(renderReport()).toContain('Sources · 23 domains');
  });

  it('marks a dereferenced source Live and leaves an unchecked one its kind', () => {
    const html = renderReport();
    expect(html).toContain('chip chip-ok');
    expect(html).toContain('Live');
    expect(html).toContain('Primary · self');
  });

  it('ships no client JavaScript to the reader of a static document', () => {
    expect(renderReport()).not.toContain('<script');
  });

  it('is noindex, because the slug is the access control (AC4)', () => {
    expect(renderReport()).toContain('name="robots"');
    expect(renderReport()).toContain('noindex');
  });

  it('escapes a title and summary that arrived from a client', () => {
    const html = renderReport({
      title: '<img src=x onerror=alert(1)>',
      summary: '</style><script>alert(2)</script>',
    });
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>alert(2)');
    expect(html).toContain('&lt;');
  });

  it('renders report prose through the safe markdown path (AC8)', () => {
    const html = renderReport({}, 'Prose.\n\n<script>alert(1)</script>\n\n[x](javascript:alert(2))');
    expect(html).not.toMatch(/<script\b/);
    expect(html).not.toContain('href="javascript:');
  });
});

describe('the unavailable states', () => {
  it('names never-published rather than collapsing to a generic 404 (AC6)', () => {
    const html = renderUnavailable('missing');
    expect(html).toContain('No report at this address');
    expect(html).toContain('HTTP 404');
  });

  it('names a withdrawal, with its date, and says the files went with it', () => {
    const html = renderUnavailable('revoked', {
      publishedAt: new Date('2026-08-01T00:00:00Z'),
      revokedAt: new Date('2026-08-08T00:00:00Z'),
    });
    expect(html).toContain('This report is no longer published');
    expect(html).toContain('withdrew it on 8 August 2026');
    expect(html).toContain('HTTP 410');
    expect(html).toContain('withdrawn 8 Aug 2026');
    expect(html).toContain('Unpublished');
  });

  it('names expiry and says what would have prevented it', () => {
    const html = renderUnavailable('expired', { expiresAt: new Date('2026-08-08T00:00:00Z') });
    expect(html).toContain('passed its retention window');
    expect(html).toContain('Claiming reports to an account is what keeps them');
    expect(html).toContain('HTTP 410');
  });

  it('distinguishes a storage failure from a report that is not there', () => {
    const html = renderUnavailable('unfetchable');
    expect(html).toContain('could not be loaded');
    // The distinction matters: told "no report here", a reader throws the link
    // away. Told "try again", they do not.
    expect(html).toContain('has not been withdrawn');
    expect(html).not.toContain('HTTP 404');
  });

  it.each<UnavailableReason>(['missing', 'revoked', 'expired', 'unfetchable'])(
    'shows no download controls on the %s state',
    (reason) => {
      const html = renderUnavailable(reason);
      expect(html).not.toContain('/download/');
      expect(html).not.toContain('Source .md');
      expect(html).not.toContain('Distilled .md');
    },
  );

  it.each<UnavailableReason>(['missing', 'revoked', 'expired', 'unfetchable'])(
    'spends no proof-red fill on the %s state',
    (reason) => {
      // An unavailable report is a statement, not a call to action.
      const html = renderUnavailable(reason);
      expect(html).not.toMatch(/background:\s*var\(--proof\)/);
      expect(html).not.toContain('btn-red');
    },
  );

  it.each<UnavailableReason>(['missing', 'revoked', 'expired', 'unfetchable'])(
    'keeps the %s state out of search results',
    (reason) => {
      expect(renderUnavailable(reason)).toContain('noindex');
    },
  );

  it('does not leak whether a slug ever existed beyond the state it names', () => {
    const html = renderUnavailable('missing');
    expect(html).not.toContain('blob.vercel-storage.com');
    expect(html).not.toContain('reports/');
  });
});

describe('the export result document', () => {
  const renderResult = (result: ExportResult): string =>
    renderToStaticMarkup(<ExportResultDocument slug={SLUG} result={result} />);

  it('names the address it went to, and says it is the only one it could go to', () => {
    const html = renderResult({ outcome: 'sent', address: 'reader@example.com' });
    expect(html).toContain('reader@example.com');
    expect(html).toContain('the only address a Dossier export can go to');
  });

  it('lists what is in the archive, so sources.md is not a surprise', () => {
    const html = renderResult({ outcome: 'sent', address: 'reader@example.com' });
    expect(html).toContain('HTML');
    expect(html).toContain('source markdown');
    expect(html).toContain('distilled markdown');
    expect(html).toContain('source registry');
  });

  it('tells a signed-out reader what to do, and that the downloads need no account', () => {
    const html = renderResult({ outcome: 'sign-in' });
    expect(html).toContain('Sign in to email yourself a copy');
    expect(html).toContain('need no account at all');
  });

  it.each<ExportResult>([
    { outcome: 'sent', address: 'reader@example.com' },
    { outcome: 'sign-in' },
    { outcome: 'rate-limited' },
    { outcome: 'send-failed' },
    { outcome: 'too-large' },
  ])('names $outcome rather than collapsing it, and states its status', (result) => {
    const html = renderResult(result);
    expect(html).toContain('class="status"');
    expect(html).toContain('HTTP ');
    expect(html).toContain(`/r/${SLUG}`);
  });

  it.each<ExportResult>([
    { outcome: 'sent', address: 'reader@example.com' },
    { outcome: 'sign-in' },
    { outcome: 'rate-limited' },
    { outcome: 'send-failed' },
    { outcome: 'too-large' },
  ])('spends no proof-red fill on the $outcome result', (result) => {
    // A result is a statement, not a call to action — the same reading the four
    // unavailable states take.
    const html = renderResult(result);
    expect(html).not.toMatch(/background:\s*var\(--proof\)/);
    expect(html).not.toContain('btn-red');
  });

  it('has no form on it, so it cannot resubmit itself', () => {
    for (const outcome of ['sent', 'sign-in', 'rate-limited'] as const) {
      const html = renderResult(
        outcome === 'sent' ? { outcome, address: 'reader@example.com' } : { outcome },
      );
      expect(html).not.toContain('<form');
    }
  });
});
