import { describe, expect, it } from 'vitest';
import { isReportSlug, newReportSlug, SLUG_LENGTH } from './slug';
import {
  ARTIFACT_KINDS,
  contentTypeFor,
  downloadFilename,
  isArtifactKind,
  MAX_ARTIFACT_BYTES,
} from './artifacts';
import { bundleFilename, isBundleSlug } from '@dossier/contract';
import { availabilityOf, anonymousRetentionDays, expiryFrom } from './availability';
import { renderReportMarkdown } from './markdown';

describe('slug', () => {
  it('is 22 base64url characters — 128 bits (AC4)', () => {
    const slug = newReportSlug();
    expect(slug).toHaveLength(SLUG_LENGTH);
    expect(slug).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('does not repeat across a large sample', () => {
    const seen = new Set(Array.from({ length: 5000 }, () => newReportSlug()));
    expect(seen.size).toBe(5000);
  });

  it('rejects everything that is not exactly a slug', () => {
    for (const bad of [
      '',
      '8fe3a686', // the mock's illustrative short id — deliberately not accepted (A9)
      'a'.repeat(21),
      'a'.repeat(23),
      'aaaaaaaaaaaaaaaaaaaa/.', // path traversal
      'aaaaaaaaaaaaaaaaaaaa%0A', // header injection
      'aaaaaaaaaaaaaaaaaaaa"a', // quote into Content-Disposition
      null,
      undefined,
      42,
      { $ne: null }, // NoSQL operator injection
    ]) {
      expect(isReportSlug(bad)).toBe(false);
    }
  });

  it('accepts what it generates', () => {
    for (let i = 0; i < 200; i += 1) expect(isReportSlug(newReportSlug())).toBe(true);
  });
});

describe('artifacts', () => {
  it('gives markdown artifacts a markdown type and html an html type', () => {
    expect(contentTypeFor('source')).toBe('text/markdown; charset=utf-8');
    expect(contentTypeFor('distilled')).toBe('text/markdown; charset=utf-8');
    expect(contentTypeFor('html')).toBe('text/html; charset=utf-8');
  });

  it('names source and distilled as two distinct files (AC2)', () => {
    const slug = newReportSlug();
    const names = ARTIFACT_KINDS.map((k) => downloadFilename(slug, k));
    expect(new Set(names).size).toBe(3);
    expect(names).toEqual([`${slug}-source.md`, `${slug}-distilled.md`, `${slug}.html`]);
  });

  it('refuses to build a filename from an unvalidated slug', () => {
    expect(() => downloadFilename('../../etc/passwd', 'source')).toThrow();
    expect(() => downloadFilename('a"; drop', 'source')).toThrow();
  });

  it('produces filenames that carry no Content-Disposition metacharacters', () => {
    for (const kind of ARTIFACT_KINDS) {
      expect(downloadFilename(newReportSlug(), kind)).toMatch(/^[A-Za-z0-9_.-]+$/);
    }
  });

  it('recognises only the three kinds', () => {
    expect(isArtifactKind('source')).toBe(true);
    expect(isArtifactKind('SOURCE')).toBe(false);
    expect(isArtifactKind('pdf')).toBe(false);
    expect(isArtifactKind(undefined)).toBe(false);
  });

  it('caps an artifact well above a real report and well below a denial of service', () => {
    expect(MAX_ARTIFACT_BYTES).toBe(16 * 1024 * 1024);
  });
});

describe('availability', () => {
  const now = new Date('2026-08-08T12:00:00Z');

  it('reads a published report with no expiry', () => {
    expect(availabilityOf({ status: 'published', expiresAt: null }, now)).toEqual({
      state: 'published',
      status: 200,
      readable: true,
    });
  });

  it('answers 410 for a withdrawn report (AC6)', () => {
    const a = availabilityOf({ status: 'revoked', expiresAt: null }, now);
    expect(a.state).toBe('revoked');
    expect(a.status).toBe(410);
    expect(a.readable).toBe(false);
  });

  it('answers 410 for an expired report (AC6)', () => {
    const a = availabilityOf({ status: 'published', expiresAt: new Date('2026-08-07T12:00:00Z') }, now);
    expect(a.state).toBe('expired');
    expect(a.status).toBe(410);
  });

  it('treats the expiry instant itself as expired', () => {
    expect(availabilityOf({ status: 'published', expiresAt: now }, now).state).toBe('expired');
  });

  it('is still readable one millisecond before expiry', () => {
    const justAfter = new Date(now.getTime() + 1);
    expect(availabilityOf({ status: 'published', expiresAt: justAfter }, now).state).toBe('published');
  });

  it('says withdrawn, not expired, when both are true', () => {
    const a = availabilityOf({ status: 'revoked', expiresAt: new Date('2020-01-01') }, now);
    expect(a.state).toBe('revoked');
  });

  it('defaults retention to 180 days and ignores nonsense', () => {
    const original = process.env.REPORT_ANON_RETENTION_DAYS;
    try {
      delete process.env.REPORT_ANON_RETENTION_DAYS;
      expect(anonymousRetentionDays()).toBe(180);
      process.env.REPORT_ANON_RETENTION_DAYS = '30';
      expect(anonymousRetentionDays()).toBe(30);
      for (const bad of ['0', '-5', 'soon', '']) {
        process.env.REPORT_ANON_RETENTION_DAYS = bad;
        expect(anonymousRetentionDays()).toBe(180);
      }
    } finally {
      if (original === undefined) delete process.env.REPORT_ANON_RETENTION_DAYS;
      else process.env.REPORT_ANON_RETENTION_DAYS = original;
    }
  });

  it('computes an expiry a whole number of days out', () => {
    expect(expiryFrom(now, 180).toISOString()).toBe('2027-02-04T12:00:00.000Z');
  });
});

describe('markdown rendering is not an XSS surface (AC8)', () => {
  // Assert on MARKUP, not on substrings. With `html: false` every `<` from the
  // source is escaped to `&lt;`, so the literal string "onerror=" surviving as
  // page TEXT is inert and expected — what would be a defect is any of it
  // reaching tag or attribute context. These patterns only match there.
  const UNESCAPED_TAG = /<(script|iframe|style|object|embed|svg|math|form|link|meta|base)\b/i;
  const EVENT_HANDLER_ATTR = /<[^>]*\son[a-z]+\s*=/i;
  const DANGEROUS_URL_ATTR = /(href|src|action|data|formaction)\s*=\s*["']?\s*(javascript|vbscript|data|file):/i;

  const mustNotAppear = (html: string) => {
    expect(html).not.toMatch(UNESCAPED_TAG);
    expect(html).not.toMatch(EVENT_HANDLER_ATTR);
    expect(html).not.toMatch(DANGEROUS_URL_ATTR);
  };

  it('escapes a raw script tag rather than emitting it', () => {
    const html = renderReportMarkdown('Findings.\n\n<script>alert(1)</script>\n');
    mustNotAppear(html);
    expect(html).toContain('&lt;script&gt;');
  });

  it.each([
    '<img src=x onerror=alert(1)>',
    '<iframe src="https://evil.example"></iframe>',
    '<style>body{display:none}</style>',
    '<object data="x"></object>',
    '<svg/onload=alert(1)>',
    '<a href="javascript:alert(1)">click</a>',
    '<!-- <script>alert(1)</script> -->',
    '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
    '<base href="https://evil.example/">',
    '<form action="https://evil.example"><button>go</button></form>',
  ])('neutralises %s', (payload) => {
    const html = renderReportMarkdown(`Body text.\n\n${payload}\n`);
    mustNotAppear(html);
    // Positive control: it went down the TEXT path, so the angle brackets are escaped.
    expect(html).toContain('&lt;');
  });

  it('renders a javascript: markdown link as inert text, not an href', () => {
    const html = renderReportMarkdown('[click](javascript:alert(1))');
    mustNotAppear(html);
    expect(html).not.toContain('<a href');
  });

  it.each(['vbscript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'file:///etc/passwd'])(
    'refuses the %s scheme',
    (href) => {
      const html = renderReportMarkdown(`[x](${href})`);
      expect(html).not.toContain('<a href');
      mustNotAppear(html);
    },
  );

  it('refuses a javascript: image source', () => {
    const html = renderReportMarkdown('![alt](javascript:alert(1))');
    mustNotAppear(html);
    expect(html).not.toContain('<img');
  });

  it('refuses a same-origin relative link from report prose', () => {
    expect(renderReportMarkdown('[settings](/api/reports)')).not.toContain('<a href');
  });

  it('keeps http and https links, hardened', () => {
    const html = renderReportMarkdown('[ANN-benchmarks](https://ann-benchmarks.com)');
    expect(html).toContain('href="https://ann-benchmarks.com"');
    expect(html).toContain('rel="nofollow noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it('keeps in-document citation anchors without adding target', () => {
    const html = renderReportMarkdown('A claim.[[4]](#s4)');
    expect(html).toContain('href="#s4"');
    expect(html).not.toContain('target="_blank"');
  });

  it('renders the ordinary report shapes it exists to render', () => {
    const html = renderReportMarkdown(
      ['## Vendor claims', '', 'Only **two** figures appear outside the vendor docs.', '', '- one', '- two', '', '> a quoted caveat', '', '```', 'code', '```'].join('\n'),
    );
    expect(html).toContain('<h2>Vendor claims</h2>');
    expect(html).toContain('<strong>two</strong>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<pre>');
  });
});

describe('the slug shape, on both sides of the contract boundary', () => {
  // `packages/contract`'s `isBundleSlug` asserts the same alphabet without being
  // able to import this module — `newReportSlug` needs `node:crypto` and the
  // contract package is platform-neutral. The duplicated pattern is therefore
  // pinned here, at the one place that can see both: the minting function and
  // the guard the bundle filenames are built through.
  it('agrees with the contract guard on a freshly minted slug', () => {
    for (let i = 0; i < 50; i += 1) {
      const slug = newReportSlug();
      expect(isReportSlug(slug)).toBe(true);
      expect(isBundleSlug(slug)).toBe(true);
      expect(bundleFilename(slug)).toBe(`dossier-${slug}.zip`);
    }
  });

  it('agrees on every rejection, so one side cannot accept what the other refuses', () => {
    const rejected = [
      '',
      'short',
      'x'.repeat(SLUG_LENGTH - 1),
      'x'.repeat(SLUG_LENGTH + 1),
      '../../etc/passwd000000',
      'AbCdEfGhIjKlMnOpQrSt.v',
      'AbCdEfGhIjKlMnOpQrSt v',
    ];
    for (const candidate of rejected) {
      expect(isReportSlug(candidate)).toBe(false);
      expect(isBundleSlug(candidate)).toBe(false);
      expect(() => bundleFilename(candidate)).toThrow(/slug guard/);
    }
  });
});
