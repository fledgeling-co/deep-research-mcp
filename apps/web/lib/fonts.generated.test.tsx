import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReportDocument } from '@/app/r/[slug]/document';
import { renderReportMarkdown } from '@/lib/reports/markdown';
import type { PublicReport } from '@/lib/reports/store';
import { FONT_FACE_CSS, FONT_FILES, FONT_PRELOADS } from '@/lib/fonts.generated';

// AC6 and AC7 of DOS-typefaces.
//
// `scripts/build-fonts.mjs` needs fontTools, so it is not part of `pnpm build` —
// a build that requires Python to render text breaks on a machine without it.
// The output is committed instead, and these tests are what keep the committed
// output honest.
//
// They deliberately do NOT re-run the generator and diff bytes. woff2 is brotli,
// and brotli's output is only stable for a fixed compressor version, so a
// byte-drift check would fail on a machine with a different fontTools and prove
// nothing about whether the page renders. What matters is the invariants: every
// rule points at a file that exists and is really a woff2, no file is orphaned,
// and no reader is sent to a third party.

const WEB_ROOT = resolve(__dirname, '..');
const FONT_DIR = join(WEB_ROOT, 'public/fonts');

/** The four bytes at the head of every woff2 file: `wOF2`. */
const WOFF2_SIGNATURE = Buffer.from([0x77, 0x4f, 0x46, 0x32]);

/**
 * A Google Fonts host inside a quote — a live reference rather than a mention.
 *
 * Assembled from fragments so the pattern itself does not contain the string it
 * looks for: the scan below reads every source file in `apps/web`, this one
 * included, and no file is exempt.
 */
const FONT_HOST_PATTERN = new RegExp(
  `['"\`]https://` + 'fonts' + `\\.(googleapis|gstatic)\\.` + 'com',
);

function urlsInCss(): string[] {
  return [...FONT_FACE_CSS.matchAll(/url\('([^']+)'\)/g)].map((m) => m[1]!);
}

describe('the generated font CSS and the files it points at', () => {
  it('declares every face DESIGN.md §3 names', () => {
    const families = new Set(FONT_FILES.map((f) => f.family));
    expect(families).toEqual(new Set(['Bricolage Grotesque', 'Space Mono', 'Newsreader']));
  });

  it('carries a real italic for the reading register', () => {
    // The report page renders markdown and markdown emits `<em>`. Without a real
    // italic the browser slants the roman, which is the one thing a serif
    // reading register cannot get away with.
    const italics = FONT_FILES.filter((f) => f.style === 'italic');
    expect(italics.length).toBeGreaterThan(0);
    expect(italics.every((f) => f.family === 'Newsreader')).toBe(true);
  });

  it('serves the mono voice at the two weights DESIGN.md uses and no others', () => {
    const mono = FONT_FILES.filter((f) => f.family === 'Space Mono');
    expect(new Set(mono.map((f) => f.weight))).toEqual(new Set(['400', '700']));
  });

  it('points every rule at a file that exists and is a woff2', () => {
    const urls = urlsInCss();
    expect(urls.length).toBe(FONT_FILES.length);
    for (const url of urls) {
      expect(url.startsWith('/fonts/')).toBe(true);
      const bytes = readFileSync(join(FONT_DIR, url.replace('/fonts/', '')));
      expect(bytes.subarray(0, 4)).toEqual(WOFF2_SIGNATURE);
    }
  });

  it('leaves nothing in public/fonts that no rule references', () => {
    // A regeneration renames every file it changed, so an orphan is a file that
    // would be served for ever and counted by nobody.
    const onDisk = readdirSync(FONT_DIR).filter((n) => !n.startsWith('.'));
    const referenced = new Set(urlsInCss().map((u) => u.replace('/fonts/', '')));
    expect(new Set(onDisk)).toEqual(referenced);
  });

  it('gives every rule a unicode-range and swap behaviour', () => {
    const blocks = FONT_FACE_CSS.split('@font-face').filter(Boolean);
    expect(blocks.length).toBe(FONT_FILES.length);
    for (const block of blocks) {
      expect(block).toContain('unicode-range:U+');
      // Without `swap` the text is invisible until the font lands, which on a
      // 250 KB reading face is a blank article.
      expect(block).toContain('font-display:swap');
    }
  });

  it('hashes filenames, so the immutable cache header in next.config.ts is safe', () => {
    for (const { file } of FONT_FILES) {
      expect(file).toMatch(/\.[0-9a-f]{8}\.woff2$/);
    }
  });

  it('preloads only the faces the first screen paints', () => {
    // A preload is a promise that the byte is needed now. `latin-ext` and the
    // italic are not: most pages never render a character from either, and
    // preloading them would spend the first screen's bandwidth on nothing.
    expect(FONT_PRELOADS.length).toBeGreaterThan(0);
    for (const href of FONT_PRELOADS) {
      expect(href).toContain('-latin.');
      expect(urlsInCss()).toContain(href);
    }
    expect(FONT_PRELOADS.some((h) => h.includes('italic'))).toBe(false);
    expect(FONT_PRELOADS.some((h) => h.includes('latin-ext'))).toBe(false);
  });
});

describe('no third-party font host survives anywhere in the web app', () => {
  const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.css', '.mjs', '.js'];
  const SKIP = new Set(['node_modules', '.next', '.turbo', 'test-results', 'public']);

  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      if (SKIP.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) sourceFiles(full, out);
      else if (SOURCE_EXTENSIONS.some((e) => entry.name.endsWith(e))) out.push(full);
    }
    return out;
  }

  it('has no quoted https://fonts.* URL left', () => {
    // Matched inside a quote deliberately. The prose in `layout.tsx`,
    // `document.tsx` and `build-fonts.mjs` names these hosts to explain why they
    // are gone, and a check that cannot tell an explanation from a live
    // reference would push the next person to delete the explanation.
    //
    // No file is exempt, including this one.
    const offenders = sourceFiles(WEB_ROOT).filter((f) =>
      FONT_HOST_PATTERN.test(readFileSync(f, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('proves the check can fail', () => {
    // The negative control. A filter that cannot fail on the thing it filters is
    // not a check — this repo lost a genuine 3.95:1 contrast failure to exactly
    // that shape, twice.
    //
    // Assembled from fragments rather than written out, because the scan above
    // reads every source file INCLUDING this one and a literal here would make
    // the suite fail on itself. The alternative — excluding this file by name —
    // is the exact move that hid the contrast failure, so it is not available.
    const host = 'https:' + '//' + 'fonts' + '.' + 'googleapis' + '.com';
    const offending = `<link href="${host}/css2?family=X" />`;
    expect(FONT_HOST_PATTERN.test(offending)).toBe(true);
  });

  it("declares font-src 'self' on every response that carries the report's own type", () => {
    // Read from the route sources rather than imported: the policies are module
    // constants inside Route Handlers, and a header this strict is worth
    // asserting where it is written rather than where it is convenient.
    for (const route of [
      'app/r/[slug]/route.tsx',
      'app/r/[slug]/email/route.tsx',
      'app/r/[slug]/download/[kind]/route.tsx',
    ]) {
      const source = readFileSync(join(WEB_ROOT, route), 'utf8');
      expect(source, route).toContain("font-src 'self'");
      expect(source, route).toContain("default-src 'none'");
      expect(source, route).not.toContain('fonts.gstatic.com;');
    }
  });
});

describe('the published report page, as a reader receives it', () => {
  const report: PublicReport = {
    slug: 'AbCdEfGhIjKlMnOpQrStUv',
    title: 'Vector DB memory claims, vendor by vendor',
    summary: 'Five vendors publish memory figures at 10M vectors.',
    panel: ['gemini', 'perplexity'],
    sourceCount: 41,
    domainCount: 23,
    citationsCheckedAt: new Date('2026-08-08T00:00:00Z'),
    sources: [{ n: 4, label: 'ANN-benchmarks', kind: 'benchmark', live: true }],
    status: 'published',
    publishedAt: new Date('2026-08-08T09:00:00Z'),
    revokedAt: null,
    expiresAt: null,
  };

  const html = (): string =>
    renderToStaticMarkup(
      <ReportDocument report={report} proseHtml={renderReportMarkdown('Body *prose*.')} />,
    );

  it('fetches nothing from a third party to render its own typography', () => {
    // The strongest form of AC6: not "the source no longer says Google" but
    // "the bytes a stranger receives name no host but ours".
    const markup = html();
    expect(markup).not.toContain('fonts.googleapis.com');
    expect(markup).not.toContain('fonts.gstatic.com');
    expect(markup).not.toContain('preconnect');
    for (const match of markup.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const url = match[1]!;
      if (url.startsWith('http')) {
        expect(url, 'a report page must not load a subresource from another origin').not.toMatch(
          /^https?:\/\/fonts\./,
        );
      }
    }
  });

  it('carries the @font-face rules and the preloads inline', () => {
    const markup = html();
    expect(markup).toContain('@font-face');
    for (const href of FONT_PRELOADS) {
      expect(markup).toContain(`href="${href}"`);
    }
  });

  it('emits real emphasis, which is why a real italic is shipped', () => {
    // `<em>` in the reading register is what the Newsreader italic exists for.
    // If the renderer ever stopped emitting it, shipping 250 KB of italic would
    // be waste and this says so.
    expect(html()).toContain('<em>prose</em>');
  });
});
