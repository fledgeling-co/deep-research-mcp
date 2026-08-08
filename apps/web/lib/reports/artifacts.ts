import { isReportSlug } from './slug';

// The artifact vocabulary lives here ONCE. The upload token, the register call,
// the page and the download route all read from this table, so they cannot
// drift into disagreeing about what a "distilled" artifact is or what type it
// carries (spec §3.3).

export const ARTIFACT_KINDS = ['source', 'distilled', 'html'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

const MARKDOWN_TYPE = 'text/markdown; charset=utf-8';
const HTML_TYPE = 'text/html; charset=utf-8';

/** 16 MiB. A 60,000-token report is ~300 KB of markdown; this is headroom, not a target. */
export const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;

/** Content types the upload token will mint for, and the only ones stored. */
export const ALLOWED_UPLOAD_CONTENT_TYPES = ['text/markdown', 'text/plain', 'text/html'];

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === 'string' && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function contentTypeFor(kind: ArtifactKind): string {
  switch (kind) {
    case 'source':
    case 'distilled':
      return MARKDOWN_TYPE;
    case 'html':
      return HTML_TYPE;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/**
 * The name the reader's browser saves the file under. Built only from a slug
 * that has passed `isReportSlug` and a kind from the closed set above, so no
 * user-controlled string reaches a `Content-Disposition` header and there is no
 * header-injection surface to defend (CP §4 A03).
 *
 * Throws rather than returning a fallback: a caller that got here with a bad
 * slug has a bug upstream, and a quietly-sanitised filename would hide it.
 */
export function downloadFilename(slug: string, kind: ArtifactKind): string {
  if (!isReportSlug(slug)) throw new Error('downloadFilename: slug failed the slug guard');
  switch (kind) {
    case 'source':
      return `${slug}-source.md`;
    case 'distilled':
      return `${slug}-distilled.md`;
    case 'html':
      return `${slug}.html`;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}
