import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { LoadedPage, PublicReport } from '@/lib/reports/store';

/**
 * `GET /r/<slug>` — the **200**, end to end at the route.
 *
 * `DOS-reports` closed with this hole named: a test-only bypass of the SSRF
 * guard was rejected (rightly — the guard is what stops `fetchArtifact`
 * becoming a request forwarder), so 34 markup unit tests stood in for the one
 * status nobody had produced.
 *
 * The hole splits cleanly in two, and only one half needs a credential:
 *
 * - **Everything except the blob fetch** — the slug check, the store read, the
 *   availability decision, the markdown render, the document composition, the
 *   status, the CSP and the cache-control — is exercised here, always, with no
 *   token and no network. Only the two module boundaries that reach a database
 *   and a bucket are stubbed. **No production code is changed and no guard is
 *   weakened**; a `vi.mock` of a module boundary is not a bypass shipped in the
 *   app.
 * - **The blob round trip itself** is `blob-roundtrip.test.ts`, gated on
 *   `BLOB_READ_WRITE_TOKEN`, which skips out loud.
 *
 * The 404 and 410 paths were already covered by the markup tests; they are
 * asserted here too because the point of this file is that the three statuses
 * are three distinct meanings produced by one function, which is the reason
 * this surface is a Route Handler rather than a page.
 */

vi.mock('@/lib/reports/store', () => ({ loadReportForPage: vi.fn() }));
vi.mock('@/lib/reports/blob', () => ({ fetchArtifactText: vi.fn() }));

const { loadReportForPage } = await import('@/lib/reports/store');
const { fetchArtifactText } = await import('@/lib/reports/blob');
const { GET } = await import('./route');

const SLUG = 'aaaaaaaaaaaaaaaaaaaaaa';
const DISTILLED = 'https://store.public.blob.vercel-storage.com/reports/x.md';

function makeReport(overrides: Partial<PublicReport> = {}): PublicReport {
  return {
    slug: SLUG,
    title: 'Which vector databases claim 10M vectors in memory',
    summary: 'Six vendors compared against their own documentation.',
    panel: ['gemini', 'perplexity'],
    sourceCount: 18,
    domainCount: 14,
    citationsCheckedAt: new Date('2026-08-01T00:00:00Z'),
    sources: [],
    status: 'published',
    publishedAt: new Date('2026-08-01T00:00:00Z'),
    revokedAt: null,
    expiresAt: null,
    ...overrides,
  };
}

function loaded(overrides: Partial<LoadedPage> = {}): LoadedPage {
  return {
    report: makeReport(),
    availability: { readable: true, state: 'published', status: 200 } as LoadedPage['availability'],
    distilledUrl: DISTILLED,
    ...overrides,
  };
}

const params = Promise.resolve({ slug: SLUG });
const request = new Request(`https://dossier.test/r/${SLUG}`);

describe('GET /r/<slug>', () => {
  beforeEach(() => {
    vi.mocked(loadReportForPage).mockReset();
    vi.mocked(fetchArtifactText).mockReset();
  });

  it('renders a published report as 200, with its prose', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(loaded());
    vi.mocked(fetchArtifactText).mockResolvedValue(
      '# Findings\n\nQdrant states an in-memory ceiling of ten million vectors.\n',
    );

    const response = await GET(request, { params });
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).toContain('Qdrant states an in-memory ceiling');
    expect(body).toContain('Which vector databases claim 10M vectors in memory');
    // The markdown really went through the renderer rather than being inlined.
    expect(body).toContain('<h1');
    expect(body.startsWith('<!doctype html>')).toBe(true);
  });

  it('fetches the distilled artifact the store named, and nothing else', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(loaded());
    vi.mocked(fetchArtifactText).mockResolvedValue('# ok\n');

    await GET(request, { params });

    expect(fetchArtifactText).toHaveBeenCalledTimes(1);
    expect(fetchArtifactText).toHaveBeenCalledWith(DISTILLED);
  });

  /**
   * The header set is the reason this is a Route Handler. An App Router page
   * cannot carry a per-response CSP, and this is the one surface serving
   * attacker-influenceable content to strangers on our origin.
   */
  it('carries the deny-by-default CSP on the 200', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(loaded());
    vi.mocked(fetchArtifactText).mockResolvedValue('# ok\n');

    const csp = (await GET(request, { params })).headers.get('Content-Security-Policy') ?? '';

    expect(csp).toContain("default-src 'none'");
    // No script-src under default-src 'none' means no script can run at all.
    expect(csp).not.toContain('script-src');
    expect(csp).toContain("img-src 'self' data:");
    expect(csp).toContain("frame-ancestors 'none'");
    // 'self', not 'none': the zip-by-email control is a form POST on this origin.
    expect(csp).toContain("form-action 'self'");
  });

  it('ships no client JavaScript to the reader', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(loaded());
    vi.mocked(fetchArtifactText).mockResolvedValue('# ok\n');
    const body = await (await GET(request, { params })).text();
    expect(body).not.toContain('<script');
  });

  it('sets the other hardening headers on the 200', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(loaded());
    vi.mocked(fetchArtifactText).mockResolvedValue('# ok\n');
    const headers = (await GET(request, { params })).headers;
    expect(headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('Referrer-Policy')).toBe('no-referrer');
  });

  /**
   * The browser revalidates every time so a withdrawal reaches a returning
   * reader at once; a shared CDN may hold it for a minute. Anything longer
   * would make revocation feel broken.
   */
  it('revalidates on every load so a withdrawal reaches a returning reader', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(loaded());
    vi.mocked(fetchArtifactText).mockResolvedValue('# ok\n');
    expect((await GET(request, { params })).headers.get('Cache-Control')).toBe(
      'public, max-age=0, s-maxage=60, stale-while-revalidate=60',
    );
  });

  it('answers a malformed slug 404 without reaching the database', async () => {
    const response = await GET(request, { params: Promise.resolve({ slug: 'nope' }) });
    expect(response.status).toBe(404);
    expect(loadReportForPage).not.toHaveBeenCalled();
  });

  it('answers an unknown slug 404', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(null);
    expect((await GET(request, { params })).status).toBe(404);
  });

  /** 410, not 404: the reader is told a human withdrew it (AC6). */
  it('answers a revoked report 410', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(
      loaded({
        availability: {
          readable: false,
          state: 'revoked',
          status: 410,
        } as LoadedPage['availability'],
        distilledUrl: null,
      }),
    );
    const response = await GET(request, { params });
    expect(response.status).toBe(410);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(fetchArtifactText).not.toHaveBeenCalled();
  });

  /**
   * Published, not withdrawn, and storage did not answer. Saying "no report
   * here" would be a lie a reader might act on by discarding the link.
   */
  it('answers 502 when the report exists and storage did not answer', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(loaded());
    vi.mocked(fetchArtifactText).mockResolvedValue(null);
    expect((await GET(request, { params })).status).toBe(502);
  });

  it('answers 502 when the report is readable but names no artifact', async () => {
    vi.mocked(loadReportForPage).mockResolvedValue(loaded({ distilledUrl: null }));
    expect((await GET(request, { params })).status).toBe(502);
    expect(fetchArtifactText).not.toHaveBeenCalled();
  });
});
