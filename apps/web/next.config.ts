import type { NextConfig } from 'next';
import { withSentryConfig } from '@sentry/nextjs';

// Baseline security headers from day one (BP §12); CSP is the deliberate gap —
// add a nonce-based CSP with the first inline script (see BP §12).
const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig: NextConfig = {
  output: 'standalone',
  // `127.0.0.1` is here for the Playwright suite, which addresses the dev server
  // by IP rather than by name: Node resolves `localhost` to ::1 first while the
  // dev server listens on IPv4, and the mismatch surfaced as ECONNREFUSED
  // partway through a run. Dev-only; it has no effect on a production build.
  allowedDevOrigins: ['dossier.local', '127.0.0.1'],
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // The self-hosted typefaces. Immutable is safe because every filename
      // carries a content hash — `scripts/build-fonts.mjs` rewrites the whole
      // directory, so a changed font is a changed URL and a stale cache cannot
      // serve the old bytes under the new name. `crossorigin` matters here: a
      // font is fetched in CORS mode even same-origin, so a preload without it
      // is a second download rather than a warm cache.
      {
        source: '/fonts/:file*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
          { key: 'Access-Control-Allow-Origin', value: '*' },
        ],
      },
      // Published report pages, and only them. A report URL is a capability —
      // the unguessable slug IS the access control — so it must not travel in a
      // Referer header to every site the report cites. The prose renderer
      // already puts `rel="noreferrer"` on outbound links; this closes the same
      // hole for anything that renderer does not emit.
      //
      // Declared here rather than only on the Response because a `headers()`
      // entry OVERRIDES a header set in a Route Handler, so the route's own
      // `no-referrer` would otherwise be silently replaced by the global
      // `strict-origin-when-cross-origin` above. Later matching rules win, so
      // this must stay below the global entry.
      { source: '/r/:path*', headers: [
        { key: 'Referrer-Policy', value: 'no-referrer' },
        // The download routes serve .md and .html files, which cannot carry a
        // `<meta name="robots">` the way the page can — the header is the only
        // way to say it there. Same reasoning as the page's own meta tag: the
        // 128-bit slug IS the access control (AC4), so "readable by whoever
        // holds the link" is the product and "findable by search" is not.
        // Recorded at docs/decisions/DR-0002-report-pages-are-noindex.md.
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ] },
    ];
  },
};

// Sourcemap upload only runs when SENTRY_AUTH_TOKEN is set; builds stay green without it.
export default withSentryConfig(nextConfig, { silent: true });
