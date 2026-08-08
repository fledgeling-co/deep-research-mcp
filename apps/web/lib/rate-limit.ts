import 'server-only';
import { redis } from './redis';

/**
 * The one counter-with-expiry in this app, so there is one place to get it
 * right.
 *
 * `lib/devices.ts` had it privately, for the upload-token limit. `DOS-exports`
 * is the second consumer, and a second copy of a rate limiter is how two
 * endpoints end up with two different notions of a window (CP §6.10's rule
 * about shared shapes, applied to a helper rather than a wire type).
 *
 * **The TTL is now self-healing.** The original set the expiry only on the
 * first increment, which CP §6.11 names exactly: a crash between `INCR` and
 * `EXPIRE` strands a key with no TTL, and the caller is rate-limited for ever.
 * Re-asserting the expiry whenever the key has none costs one round trip on a
 * path that was already doing two, and removes a permanent lockout.
 */
export async function underLimit(
  key: string,
  ceiling: number,
  windowSeconds: number,
): Promise<boolean> {
  const client = redis();
  const n = await client.incr(key);
  if (n === 1) {
    await client.expire(key, windowSeconds);
  } else {
    const ttl = await client.ttl(key);
    // -1 is "exists, no expiry" — the stranded key. -2 is "gone", which cannot
    // happen between the INCR above and here, and re-asserting is harmless.
    if (ttl < 0) await client.expire(key, windowSeconds);
  }
  return n <= ceiling;
}
