/**
 * Comparing a bearer token, in one place.
 *
 * Two transports authenticate now — the standalone HTTP server in `server.ts`
 * and the in-process handler in `rpc.ts` — and a second copy of a constant-time
 * compare is a second chance to write `===` by accident. It lives here rather
 * than in either of them because `rpc.ts` must not import `server.ts`: that file
 * imports `fastmcp`, and pulling fastmcp into `apps/web`'s bundle to reuse eight
 * lines would be a poor trade.
 */

import { timingSafeEqual } from 'node:crypto';

/**
 * Constant-time comparison against every configured token (CP §4 A02).
 *
 * A length check first, because `timingSafeEqual` throws on unequal lengths —
 * and that throw is itself a length oracle if it escapes, so it is answered as a
 * plain mismatch. The loop does not return early: running to the end whatever it
 * finds means the time taken does not reveal which token position matched.
 */
export function tokenMatches(candidate: string, tokens: readonly string[]): boolean {
  const given = Buffer.from(candidate);
  let matched = false;
  for (const token of tokens) {
    const expected = Buffer.from(token);
    if (expected.length === given.length && timingSafeEqual(expected, given)) matched = true;
  }
  return matched;
}

/** The token on an `Authorization: Bearer …` header, or the empty string. */
export function bearerFrom(header: string | null | undefined): string {
  if (typeof header !== 'string') return '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() ?? '';
}
