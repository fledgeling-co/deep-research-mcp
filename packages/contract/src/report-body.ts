/**
 * `report-body.ts` — the contract for returning a report's TEXT to a caller.
 *
 * Two consumers need the identical rule and they are in different processes:
 * `dossier-app-mcp` returns report text to an agent, and `apps/api`'s
 * `/v1/reports/:slug/body/:kind` returns it to the Mac and the phone. CP §6.10
 * prefers a shared package over twin parity tests exactly here — the compiler
 * enforces agreement instead of a reviewer noticing that one side clamps at
 * 40,000 and the other at 50,000.
 *
 * All of this lived in `packages/app-mcp/src/reports.ts` until `apps/api` needed
 * it. It MOVED here rather than being copied, and that file re-exports it under
 * its existing names, so every call site there is unchanged and there is still
 * one definition in the product. That is the move `export.ts` documents for
 * `ARTIFACT_KINDS`, applied before a second copy exists rather than after it has
 * drifted.
 *
 * Nothing here touches a network, a filesystem or a clock. Every function is
 * pure, so the rule is assertable without a server.
 */

// ── which artifacts come back as text ────────────────────────────────────────

/**
 * The two artifacts a reader can usefully take as text.
 *
 * `html` is deliberately absent, and the reason is worth keeping written down:
 * it is client-generated and untrusted, `apps/web` serves it under
 * `Content-Security-Policy: default-src 'none'; sandbox` because of that, and it
 * can be megabytes. Pouring it into an agent's context — or a phone's — is a
 * worse idea than handing over the download URL. A caller that asks for it is
 * told where to get it rather than quietly given something else.
 */
export const MARKDOWN_ARTIFACT_KINDS = ['source', 'distilled'] as const;
export type MarkdownArtifactKind = (typeof MARKDOWN_ARTIFACT_KINDS)[number];

export function isMarkdownArtifactKind(value: unknown): value is MarkdownArtifactKind {
  return (
    typeof value === 'string' && (MARKDOWN_ARTIFACT_KINDS as readonly string[]).includes(value)
  );
}

// ── the ceiling ──────────────────────────────────────────────────────────────

/**
 * The ceiling on text returned into one response.
 *
 * A ~60,000-token report is roughly 300 KB of markdown. This is well under that,
 * on purpose: the engine's own `research_read` exists because returning a whole
 * report inline is how a caller's context dies, and every client here inherits
 * the rule rather than rediscovering it.
 */
export const DEFAULT_MAX_CHARS = 40_000;
export const MAX_MAX_CHARS = 200_000;

/**
 * The floor. A caller asking for 5 characters has made a mistake, and answering
 * with 5 characters of a research report is a worse answer than answering with
 * a readable minimum and saying it truncated.
 */
export const MIN_MAX_CHARS = 1_000;

/** Clamp a caller's ceiling into range. Non-integers are truncated, not rejected. */
export function clampMaxChars(maxChars: number): number {
  if (!Number.isFinite(maxChars)) return DEFAULT_MAX_CHARS;
  return Math.min(Math.max(Math.trunc(maxChars), MIN_MAX_CHARS), MAX_MAX_CHARS);
}

// ── the clamp itself ─────────────────────────────────────────────────────────

export type ClampedReportText = {
  /** At most `clampMaxChars(maxChars)` characters. */
  text: string;
  /** The length of the WHOLE artifact, not of `text`. */
  totalChars: number;
  truncated: boolean;
  /** Non-null exactly when `truncated`. */
  truncationNote: string | null;
};

/**
 * Truncation is stated, never silent.
 *
 * A caller that does not know it was cut will reason about a report it has only
 * the beginning of, and will do so confidently — which is the failure this
 * function exists to make impossible rather than merely discouraged.
 *
 * One function returning all four fields, rather than four fields assembled at
 * each call site, is the whole design: `truncationNote` is non-null exactly when
 * `truncated` is true because there is a single return statement where both are
 * decided, so no consumer can set one and forget the other.
 */
export function clampReportText(full: string, maxChars: number): ClampedReportText {
  const ceiling = clampMaxChars(maxChars);
  const truncated = full.length > ceiling;
  return {
    text: truncated ? full.slice(0, ceiling) : full,
    totalChars: full.length,
    truncated,
    truncationNote: truncated
      ? `Truncated: showing the first ${ceiling} of ${full.length} characters. Raise maxChars, or ` +
        'open the download URL for the whole file.'
      : null,
  };
}
