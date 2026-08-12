/**
 * Reports, and each MD file individually.
 *
 * This half of the server runs entirely against endpoints that are merged and
 * working: `GET /api/reports` on the app origin, and the public
 * `GET /r/<slug>/download/<kind>` the published page already serves.
 *
 * Two URLs are in play and they do different jobs (spec D8):
 *
 * - **The shareable URL** comes from the deployment, because only the
 *   deployment knows its own public base — `REPORT_PUBLIC_BASE_URL` exists in
 *   `apps/web` precisely because reports are published on a different host from
 *   the app. It is returned for a human to open. It is never fetched.
 * - **The download URL** is built here, from the configured origin and a slug
 *   this package validated. That is the only kind of URL this process
 *   dereferences.
 */

import { z } from 'zod';
import {
  clampReportText,
  DEFAULT_MAX_CHARS,
  isMarkdownArtifactKind,
  MARKDOWN_ARTIFACT_KINDS,
  MAX_MAX_CHARS,
  type MarkdownArtifactKind,
} from '@dossier/contract';
import type { DossierClient } from './client.js';
import { safeSegment } from './client.js';

export const REPORTS_PATH = '/api/reports';

/**
 * 22 base64url characters — 16 CSPRNG bytes, 128 bits.
 *
 * Mirrors `apps/web/lib/reports/slug.ts`, whose comment records why it is not
 * the 8 hex characters the mock's URL chrome draws: 32 bits is walkable in
 * minutes, and a published report page is public. Pinned by a test so the two
 * cannot drift silently.
 */
export const SLUG_LENGTH = 22;

export class BadSlugError extends Error {
  constructor(value: string) {
    super(
      `${JSON.stringify(value.slice(0, 40))} is not a Dossier report id. They are ${SLUG_LENGTH} ` +
        'characters of letters, digits, hyphen and underscore — the tail of a report URL, ' +
        'as in /r/<id>.',
    );
    this.name = 'BadSlugError';
  }
}

/**
 * Narrow before anything is built from it.
 *
 * `safeSegment` is the security property — nothing that could leave the path it
 * was meant for reaches a URL. The length check is the diagnosis: without it a
 * mistyped id becomes a 404 that reads like a missing report rather than like a
 * malformed argument.
 */
export function reportSlug(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length !== SLUG_LENGTH) throw new BadSlugError(trimmed);
  try {
    return safeSegment(trimmed);
  } catch {
    throw new BadSlugError(trimmed);
  }
}

// ── artifacts ────────────────────────────────────────────────────────────────

/**
 * The artifact vocabulary, mirroring `apps/web/lib/reports/artifacts.ts`.
 *
 * `source` and `distilled` are the two **MD files** the brief asks for
 * individually; `html` is the rendered report. `publishReport` requires all
 * three, so a published report has all three.
 */
export const ARTIFACT_KINDS = ['source', 'distilled', 'html'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/**
 * The two an agent can usefully read into its own context.
 *
 * Re-exported from `@dossier/contract` rather than defined here. `apps/api`'s
 * `/v1/reports/:slug/body/:kind` returns the same two artifacts as text to the
 * Mac and the phone, and one rule in two processes is the case CP §6.10 keeps a
 * shared package for. The names here are unchanged, so every call site in this
 * package — and `tools.ts`'s `z.enum(MARKDOWN_KINDS)` — is untouched.
 */
export const MARKDOWN_KINDS = MARKDOWN_ARTIFACT_KINDS;
export type MarkdownKind = MarkdownArtifactKind;

export function isMarkdownKind(value: string): value is MarkdownKind {
  return isMarkdownArtifactKind(value);
}

export type ArtifactEntry = {
  kind: ArtifactKind;
  /** What a browser saves it as — `apps/web`'s `downloadFilename`, same rule. */
  filename: string;
  contentType: string;
  /** Built here, from the configured origin. */
  downloadUrl: string;
  /** Whether `read_report_file` will return its text. */
  readableAsText: boolean;
  note: string | null;
};

export function artifactPath(slug: string, kind: ArtifactKind): string {
  return `/r/${reportSlug(slug)}/download/${kind}`;
}

function filenameFor(slug: string, kind: ArtifactKind): string {
  switch (kind) {
    case 'source':
      return `${slug}-source.md`;
    case 'distilled':
      return `${slug}-distilled.md`;
    case 'html':
      return `${slug}.html`;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function contentTypeFor(kind: ArtifactKind): string {
  return kind === 'html' ? 'text/html; charset=utf-8' : 'text/markdown; charset=utf-8';
}

/**
 * One entry per artifact — never concatenated, never rolled into one blob.
 *
 * That is the brief's second acceptance criterion read literally: "return each
 * available MD file (source and distilled), individually".
 *
 * The HTML artifact is listed with its URL and is not readable as text. It is
 * the rendered report, it can be megabytes, and `apps/web` serves it with
 * `Content-Security-Policy: default-src 'none'; sandbox` because it is
 * client-generated and untrusted — pouring that into an agent's context is a
 * worse idea than handing over the link.
 */
export function artifactsFor(client: DossierClient, slug: string): ArtifactEntry[] {
  return ARTIFACT_KINDS.map((kind) => ({
    kind,
    filename: filenameFor(slug, kind),
    contentType: contentTypeFor(kind),
    downloadUrl: client.urlFor('cloud', artifactPath(slug, kind)),
    readableAsText: isMarkdownKind(kind),
    note: isMarkdownKind(kind)
      ? null
      : 'The rendered report. Open the URL; it is not returned as text because it is untrusted, ' +
        'client-generated HTML and can be megabytes.',
  }));
}

// ── the wire ─────────────────────────────────────────────────────────────────

const sourceSchema = z.object({
  n: z.number().int(),
  label: z.string().max(200),
  kind: z.string().max(60),
  live: z.boolean(),
});

/**
 * An http(s) URL, with the scheme actually checked.
 *
 * `z.string().url()` is a parseability check, not a scheme check:
 * `javascript:alert(1)` passes it, which a test here caught. CP §4 A03 names
 * this exactly — "validate scheme before rendering a user-controlled string as
 * `href` — block `javascript:` / `data:` schemes" — and this value is returned
 * to an agent that may hand it to a human to click.
 */
const httpUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const protocol = new URL(value).protocol;
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'must be an http or https URL');

/**
 * `apps/web`'s `PublicReport`, plus the `url` its route adds.
 *
 * `url` is scheme-checked and bounded, because it is returned to an agent that
 * may hand it to a human to open. It is our own deployment's claim about its
 * own public base — the one thing it is genuinely the authority on — and it is
 * still never fetched.
 */
export const reportSchema = z.object({
  slug: z.string().max(64),
  title: z.string().max(300),
  summary: z.string().max(600),
  panel: z.array(z.string().max(80)).max(12).default([]),
  sourceCount: z.number().int().default(0),
  domainCount: z.number().int().default(0),
  citationsCheckedAt: z.coerce.date().nullish(),
  sources: z.array(sourceSchema).max(500).default([]),
  status: z.enum(['published', 'revoked']),
  publishedAt: z.coerce.date(),
  revokedAt: z.coerce.date().nullish(),
  expiresAt: z.coerce.date().nullish(),
  url: httpUrlSchema,
});
export type Report = z.infer<typeof reportSchema>;

export const reportListSchema = z.object({ reports: z.array(reportSchema).max(500) });

export type ReportsFailure = { ok: false; message: string };

export function isReportsFailure(value: unknown): value is ReportsFailure {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false;
}

export async function listReports(client: DossierClient): Promise<Report[] | ReportsFailure> {
  const result = await client.json<unknown>(REPORTS_PATH, { origin: 'cloud' });
  if (!result.ok) return { ok: false, message: result.message };

  const parsed = reportListSchema.safeParse(result.value);
  if (!parsed.success) {
    return {
      ok: false,
      // Field paths only. A report row carries a title and a summary of the
      // user's own research (CP §1).
      message:
        'The deployment answered with a report list this server could not read. Fields at fault: ' +
        `${parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ')}.`,
    };
  }
  return parsed.data.reports;
}

/**
 * One report the calling device owns.
 *
 * Found in the device's own list rather than by a fetch of its own, because
 * `apps/web` serves no per-slug metadata route for an owner — `GET /api/reports`
 * and the public page are what exist. Adding a route would mean editing an app
 * a sibling item owns, for a read the list already answers.
 */
export async function getReport(
  client: DossierClient,
  slug: string,
): Promise<Report | ReportsFailure> {
  const wanted = reportSlug(slug);
  const reports = await listReports(client);
  if (isReportsFailure(reports)) return reports;

  const found = reports.find((r) => r.slug === wanted);
  if (found === undefined) {
    return {
      ok: false,
      message:
        `No report ${wanted} belongs to this device. \`list_reports\` shows the ones that do. ` +
        'A report published by another device is still readable at its own URL, and ' +
        '`read_report_file` will fetch its files by id.',
    };
  }
  return found;
}

// ── availability ─────────────────────────────────────────────────────────────

export type Availability = {
  readable: boolean;
  state: 'published' | 'revoked' | 'expired';
  /** The sentence a tool result renders. */
  reason: string | null;
};

/**
 * Advisory. The download route is the authority.
 *
 * The precedence — **revocation outranks expiry** — mirrors
 * `apps/web/lib/reports/availability.ts`, whose comment gives the reason:
 * telling a reader "this expired" when a human actually pulled it is the wrong
 * sentence. This is a client-side read of fields the list already returned, so
 * it can be stale by a moment; every real fetch runs the server's own decision
 * and a 410 there is what a tool reports.
 */
export function availabilityOf(report: Report, now: Date): Availability {
  if (report.status === 'revoked') {
    return {
      readable: false,
      state: 'revoked',
      reason: 'Withdrawn by whoever published it. Its files are no longer served.',
    };
  }
  if (report.expiresAt && report.expiresAt.getTime() <= now.getTime()) {
    return {
      readable: false,
      state: 'expired',
      reason:
        'Past its retention window. Reports published without an account are held for a limited ' +
        'period; claiming a device keeps its reports.',
    };
  }
  return { readable: true, state: 'published', reason: null };
}

// ── reading one file ─────────────────────────────────────────────────────────

/**
 * The ceiling on text returned into a tool result.
 *
 * Re-exported from `@dossier/contract`, where the rule now lives so that this
 * server and `apps/api`'s body route cannot clamp at different lengths or
 * describe the same truncation with different sentences. The reasoning behind
 * the numbers is recorded there.
 */
export { DEFAULT_MAX_CHARS, MAX_MAX_CHARS };

export type ReadFileResult = {
  slug: string;
  kind: MarkdownKind;
  filename: string;
  downloadUrl: string;
  text: string;
  totalChars: number;
  truncated: boolean;
  /** Non-null exactly when `truncated`. */
  truncationNote: string | null;
};

export async function readReportFile(
  client: DossierClient,
  slug: string,
  kind: MarkdownKind,
  maxChars: number = DEFAULT_MAX_CHARS,
): Promise<ReadFileResult | ReportsFailure> {
  const id = reportSlug(slug);
  const path = artifactPath(id, kind);

  const result = await client.text(path, { origin: 'cloud', as: 'text' });
  if (!result.ok) {
    // The download route answers 410 for both withdrawn and expired and renders
    // an HTML page saying which. Naming the two here would be guessing at which
    // one from a status code that deliberately does not distinguish them.
    if (result.status === 410) {
      return {
        ok: false,
        message:
          `Report ${id} is no longer served: it was either withdrawn by its publisher or has ` +
          'passed its retention window. Its page states which.',
      };
    }
    if (result.kind === 'absent') {
      return { ok: false, message: `No report ${id} is published at ${client.originFor('cloud')}.` };
    }
    return { ok: false, message: result.message };
  }

  const full = result.value.text;
  return {
    slug: id,
    kind,
    filename: filenameFor(id, kind),
    downloadUrl: client.urlFor('cloud', path),
    // One call decides the text, the total and the note together, so this
    // result cannot report a truncation it did not perform or perform one it
    // did not report.
    ...clampReportText(full, maxChars),
  };
}
