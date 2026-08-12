import { isMarkdownArtifactKind, type MarkdownArtifactKind } from '@dossier/contract';

/**
 * The route's inputs, narrowed before anything is built from them.
 *
 * Validated here rather than by class-validator decorators for the reason
 * `SyncController` records for its own body: the rules ARE the security
 * property, and restating them in decorators would be a second, weaker copy.
 * Both values also arrive as path segments, which class-validator does not
 * reach without a pipe per parameter.
 *
 * Note what is NOT in this file: a fleet id. No route in this app takes one
 * from the caller (CP §4 A01) — it comes from `DeviceCredentialGuard`, off the
 * device row the credential hashed to. There is no DTO for it because there is
 * no wire field for it.
 */

/**
 * 22 base64url characters — 16 CSPRNG bytes, 128 bits.
 *
 * Mirrors `apps/web/lib/reports/slug.ts` and `packages/app-mcp`'s
 * `SLUG_LENGTH`, whose comments record why it is not the 8 hex characters the
 * mock's URL chrome draws: 32 bits is walkable in minutes and a published
 * report page is public.
 */
export const SLUG_LENGTH = 22;

const SLUG_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * The shape check runs before the slug reaches the hop, so a malformed id is a
 * 400 here rather than a round trip and a 404 that reads like a missing report.
 * It is also what keeps a caller-controlled string out of a URL this process
 * builds.
 */
export function isReportSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_PATTERN.test(value);
}

export type ParsedBodyRequest =
  | { ok: true; slug: string; kind: MarkdownArtifactKind; maxChars: number | undefined }
  | { ok: false; reason: 'slug' | 'kind' | 'html' | 'maxChars' };

/**
 * `html` is refused with its own reason rather than folded into `kind`.
 *
 * It is a real artifact and the caller is not confused about the vocabulary —
 * they have asked for the rendered report as text. The answer is where to get
 * it, which needs a different sentence from "that is not an artifact kind".
 * `packages/app-mcp` already draws the same line and states why: the HTML is
 * client-generated, untrusted, served under a sandbox CSP, and can be megabytes.
 */
export function parseBodyRequest(
  slug: unknown,
  kind: unknown,
  maxChars: unknown,
): ParsedBodyRequest {
  if (!isReportSlug(slug)) return { ok: false, reason: 'slug' };
  if (kind === 'html') return { ok: false, reason: 'html' };
  if (!isMarkdownArtifactKind(kind)) return { ok: false, reason: 'kind' };

  if (maxChars === undefined || maxChars === '') {
    return { ok: true, slug, kind, maxChars: undefined };
  }
  // A query parameter is a string. `Number('')` is 0 and `Number(' ')` is 0,
  // which is why the empty case is taken above rather than left to coercion.
  const parsed = Number(maxChars);
  if (!Number.isFinite(parsed) || parsed <= 0) return { ok: false, reason: 'maxChars' };

  // Deliberately NOT clamped here. `clampReportText` clamps at the point the
  // text is cut, and clamping twice in two places is how the two drift.
  return { ok: true, slug, kind, maxChars: parsed };
}
