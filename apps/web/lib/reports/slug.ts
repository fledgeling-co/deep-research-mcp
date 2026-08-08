import { randomBytes } from 'node:crypto';

// A report slug is the whole of a published report's access control: the page
// is public, so an enumerable slug is an enumerable corpus of other people's
// research. 16 CSPRNG bytes → 22 base64url characters → 128 bits (spec AC4).
//
// The mock's URL chrome reads /r/8fe3a686 — 8 hex characters, 32 bits, walkable
// in minutes. That is illustrative text in a design mock, not a behavioural
// contract; the acceptance sketch's "report URLs are unguessable" governs, and
// the divergence is recorded as assumption A9 on the spec.
const SLUG_BYTES = 16;
export const SLUG_LENGTH = 22;

const SLUG_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export function newReportSlug(): string {
  return randomBytes(SLUG_BYTES).toString('base64url');
}

/**
 * Guard every slug taken from a URL path before it reaches the database or a
 * response header. Mongoose would coerce an object-shaped query parameter, and
 * a slug reaches `Content-Disposition` via `downloadFilename` — narrowing the
 * alphabet here is what makes both call sites safe by construction.
 */
export function isReportSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_PATTERN.test(value);
}
