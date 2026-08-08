import type { NextConfig } from 'next';

/**
 * `frame-ancestors 'none'` alongside `X-Frame-Options` — the modern directive
 * and the legacy header, because a console that can be framed is a console that
 * can be clickjacked into suspending an account.
 *
 * `'unsafe-inline'` on `style-src` and not on `script-src`. CP §6.7 is explicit
 * that the inline allowance nullifies CSP's main XSS protection on scripts, and
 * this app carries no inline script; styles are CSS Modules with a small inline
 * token block in the layout, and nonce-ing those is the follow-up CP §6.7
 * itself recommends deferring.
 *
 * `connect-src 'self'` is honest here: every call this UI makes goes to its own
 * origin. `apps/api` and `apps/web` are reached from the SERVER, over signed
 * hops, so no browser here ever talks to them — which is the point of the BFF
 * shape and the reason the admin secrets never reach a bundle.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy', value: CSP },
];

const nextConfig: NextConfig = {
  output: 'standalone',
  allowedDevOrigins: ['admin.dossier.local'],
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
