import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { MARKDOWN_ARTIFACT_KINDS } from '@dossier/contract';

/**
 * The internal hop that serves a report's TEXT to `apps/api`.
 *
 * `apps/api` holds the device credential and resolves it to a fleet; this app
 * holds the report store and the blob. Neither can answer alone, so one of them
 * has to ask the other, and this is that ask.
 *
 * **It reuses the api→web signing scheme rather than inventing one.**
 * `HttpBudgetNotifier` already signs an HMAC over the raw request body and
 * `app/api/internal/budget-notice/route.ts` already verifies it before parsing
 * (CP §4 A08). A second cross-app transport would be a second thing to get
 * wrong, and this repo has twice paid for a second copy of something.
 *
 * Two deliberate differences from that channel:
 *
 * 1. **A distinct secret** (BP §13, and the reasoning `InternalSignatureGuard`
 *    already states for its own). Three internal secrets now exist and they
 *    authorise three different things: `INTERNAL_BILLING_SECRET` mints
 *    entitlements, `INTERNAL_NOTIFY_SECRET` sends mail, and this one reads a
 *    user's research. A compromise of one must not be a compromise of the
 *    others.
 *
 * 2. **A freshness bound.** The notice channel's signature covers a body with
 *    no timestamp, so a captured request replays for ever. A replayed budget
 *    notice is a duplicate email; a replayed body request is a captured read
 *    that keeps working. `issuedAt` plus a ±120 s window costs nothing and
 *    closes it.
 */

/** Signed over the exact bytes sent, never over a re-serialisation (CP §4 A08). */
export function signReportBodyRequest(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * Constant-time, and length-checked FIRST (CP §4 A02).
 *
 * `timingSafeEqual` throws on a length mismatch rather than returning false, so
 * without the length check a truncated signature is an unhandled exception
 * instead of a refusal — a 500 where a 401 belongs, and a distinguishable one.
 */
export function verifyReportBodyRequest(
  rawBody: string,
  secret: string,
  signature: string,
): boolean {
  const expected = signReportBodyRequest(rawBody, secret);
  if (expected.length !== signature.length) return false;
  return timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(signature, 'utf8'));
}

/** How far out of step the two clocks may be before a signed request is refused. */
export const REQUEST_SKEW_MS = 120_000;

/**
 * Both directions, deliberately.
 *
 * A future `issuedAt` is refused as firmly as a stale one: an attacker who can
 * choose the timestamp would otherwise mint a request that stays valid for as
 * long as they like, which is the replay this bound exists to stop.
 */
export function isFresh(issuedAt: number, now: number, skewMs: number = REQUEST_SKEW_MS): boolean {
  if (!Number.isFinite(issuedAt)) return false;
  return Math.abs(now - issuedAt) <= skewMs;
}

// ── the wire ─────────────────────────────────────────────────────────────────

/**
 * `fleetId` is trusted because the signature is — the same reasoning
 * `budget-notice`'s schema records for its `accountId`. A caller who could
 * choose a fleet here could already choose one there, and the answer in both
 * cases is that they cannot produce the HMAC.
 *
 * `.strict()`, so a field nobody expected is a parse failure rather than an
 * ignored extra.
 */
export const reportBodyRequestSchema = z
  .object({
    slug: z.string().min(1).max(64),
    kind: z.enum(MARKDOWN_ARTIFACT_KINDS),
    fleetId: z.string().min(1).max(64),
    /** Epoch milliseconds, bound into the signature and checked by `isFresh`. */
    issuedAt: z.number().int(),
    maxChars: z.number().int().positive().optional(),
  })
  .strict();

export type ReportBodyRequest = z.infer<typeof reportBodyRequestSchema>;

// ── fetching the bytes ───────────────────────────────────────────────────────

/** 16 MiB, matching `MAX_ARTIFACT_BYTES` — the ceiling the upload side enforces. */
export const MAX_BODY_BYTES = 16 * 1024 * 1024;

export type ArtifactTextResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'unreachable' | 'too-large' };

/**
 * Fetch an artifact's bytes and return its text.
 *
 * The URL comes from our own store's row and is never a caller's claim, so
 * there is no SSRF surface here to defend — but it is also never returned or
 * logged. A Vercel Blob URL is permanent, so handing one out would make
 * revocation cosmetic, which is the property `PublicReport` deliberately has no
 * field to break.
 *
 * An explicit timeout (CP §6.12), because a hung blob store must not hold a
 * request open, and a byte ceiling read from `Content-Length` before the body is
 * buffered — a 16 MiB ceiling enforced after reading 2 GB into memory is not a
 * ceiling.
 */
export async function fetchArtifactText(
  url: string,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<ArtifactTextResult> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  } catch {
    return { ok: false, reason: 'unreachable' };
  }
  if (!response.ok) return { ok: false, reason: 'unreachable' };

  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: 'too-large' };

  const text = await response.text();
  // Checked again after reading: `Content-Length` is the store's claim, and a
  // chunked response carries none at all, so the header check is an early exit
  // rather than the guarantee.
  if (Buffer.byteLength(text, 'utf8') > maxBytes) return { ok: false, reason: 'too-large' };
  return { ok: true, text };
}
