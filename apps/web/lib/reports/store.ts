import 'server-only';
import { ReportModel } from '../models';
import { db } from '../db';
import { anonymousRetentionDays, availabilityOf, expiryFrom, type ReportAvailability } from './availability';
import { newReportSlug } from './slug';
import { isOwnArtifactPathname } from './paths';
import { verifyBlob, fetchArtifactText } from './blob';
import { ARTIFACT_KINDS, contentTypeFor, type ArtifactKind } from './artifacts';

// Every read here scopes its owner INTO the query filter rather than fetching
// and then comparing (CP §4 A01). `revokeReport` is the one that matters: a
// post-fetch `if (report.deviceId !== device.id)` is the same code one early
// return away from being an IDOR, and there is no way to write that mistake if
// the deviceId is part of the filter.

/**
 * The public projection. Note what is NOT here: `artifacts`.
 *
 * Spec A3 says a raw Blob URL never reaches a reader, and a Vercel Blob URL is
 * permanent — handing one out would make revocation cosmetic. The strongest
 * available guarantee is a type that has no field to leak, because then every
 * present and future call site that serialises a report is checked by the
 * compiler rather than by whoever reviews it. `loadArtifact` below is the only
 * function that reads a URL, and its return value never reaches a serialiser.
 */
export type PublicSource = {
  n: number;
  label: string;
  kind: string;
  live: boolean;
};

export type PublicReport = {
  slug: string;
  title: string;
  summary: string;
  panel: string[];
  sourceCount: number;
  domainCount: number;
  citationsCheckedAt: Date | null;
  sources: PublicSource[];
  status: 'published' | 'revoked';
  publishedAt: Date;
  revokedAt: Date | null;
  expiresAt: Date | null;
};

/** The fields the public projection reads — `artifacts` is deliberately absent. */
const PUBLIC_FIELDS =
  'slug title summary panel sourceCount domainCount citationsCheckedAt sources status publishedAt revokedAt expiresAt';

type PublicRow = {
  slug: string;
  title: string;
  summary: string;
  panel?: string[];
  sourceCount?: number;
  domainCount?: number;
  citationsCheckedAt?: Date | null;
  sources?: PublicSource[];
  status: 'published' | 'revoked';
  publishedAt: Date;
  revokedAt?: Date | null;
  expiresAt?: Date | null;
};

function toPublic(row: PublicRow): PublicReport {
  return {
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    panel: row.panel ?? [],
    sourceCount: row.sourceCount ?? 0,
    domainCount: row.domainCount ?? 0,
    citationsCheckedAt: row.citationsCheckedAt ?? null,
    sources: row.sources ?? [],
    status: row.status,
    publishedAt: row.publishedAt,
    revokedAt: row.revokedAt ?? null,
    expiresAt: row.expiresAt ?? null,
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The public page's loader. Returns null only when no such slug exists. */
export async function getReportBySlug(slug: string): Promise<PublicReport | null> {
  await db();
  const row = await ReportModel.findOne({ slug }).select(PUBLIC_FIELDS).lean<PublicRow | null>();
  return row ? toPublic(row) : null;
}

export type ReportPage = {
  report: PublicReport;
  availability: ReportAvailability;
  /** The distilled markdown. Null when unreadable, or when the fetch failed. */
  prose: string | null;
  /** Readable, but the prose could not be fetched — the page answers 502, not 200. */
  degraded: boolean;
};

/**
 * Everything `GET /r/<slug>` needs, in one round trip, with the Blob URL kept
 * inside this module.
 *
 * The page renders the DISTILLED MARKDOWN, never the uploaded HTML (spec A2):
 * the HTML artifact is LLM-produced and client-uploaded, so rendering it on our
 * origin would be textbook stored XSS. Fetching the prose here rather than
 * handing the route a URL is what keeps A3's "no reader ever sees a Blob
 * address" true of the route layer as well as of the response body.
 */
export async function loadReportPage(slug: string, now: Date): Promise<ReportPage | null> {
  await db();
  const row = await ReportModel.findOne({ slug })
    .select(`${PUBLIC_FIELDS} artifacts.distilled.url`)
    .lean<(PublicRow & { artifacts?: { distilled?: { url?: string } } }) | null>();
  if (!row) return null;

  const report = toPublic(row);
  const availability = availabilityOf({ status: row.status, expiresAt: row.expiresAt ?? null }, now);
  if (!availability.readable) {
    return { report, availability, prose: null, degraded: false };
  }

  const url = row.artifacts?.distilled?.url;
  const prose = url ? await fetchArtifactText(url).catch(() => null) : null;
  return { report, availability, prose, degraded: prose === null };
}

export type LoadedArtifact = {
  availability: ReportAvailability;
  /** Populated only when `availability.readable`; the download route never reads it otherwise. */
  url: string | null;
  contentType: string;
};

export type LoadedPage = {
  report: PublicReport;
  availability: ReportAvailability;
  /**
   * The distilled markdown's blob URL, for the page to fetch and render. Null
   * unless the report is readable. Scoped to this one return type and never
   * serialised — `PublicReport` above still has no artifacts field.
   */
  distilledUrl: string | null;
};

/**
 * The public page's loader: metadata, availability and the one artifact URL the
 * page needs, in a single indexed query.
 *
 * One query rather than two because this is the hottest path in the feature —
 * every reader of every shared link lands here.
 */
export async function loadReportForPage(slug: string, now: Date): Promise<LoadedPage | null> {
  await db();
  const row = await ReportModel.findOne({ slug })
    .select(`${PUBLIC_FIELDS} artifacts.distilled.url`)
    .lean<(PublicRow & { artifacts?: { distilled?: { url?: string } } }) | null>();
  if (!row) return null;

  const availability = availabilityOf({ status: row.status, expiresAt: row.expiresAt ?? null }, now);
  return {
    report: toPublic(row),
    availability,
    distilledUrl: availability.readable ? (row.artifacts?.distilled?.url ?? null) : null,
  };
}

/**
 * The download route's loader.
 *
 * It runs the SAME `availabilityOf` the page runs, which is the point: a
 * withdrawn report that 410s on the page and still streams its bytes from a
 * download route is exactly the split-brain CP §4 A01 exists to prevent. The
 * URL is left null unless the report is readable, so the caller cannot fetch
 * an artifact belonging to a withdrawn report even by ignoring the state.
 */
export async function loadArtifact(
  slug: string,
  kind: ArtifactKind,
  now: Date,
): Promise<LoadedArtifact | null> {
  await db();
  const row = await ReportModel.findOne({ slug })
    .select(`status expiresAt artifacts.${kind}.url`)
    .lean<{
      status: 'published' | 'revoked';
      expiresAt?: Date | null;
      artifacts?: Partial<Record<ArtifactKind, { url?: string }>>;
    } | null>();
  if (!row) return null;

  const availability = availabilityOf({ status: row.status, expiresAt: row.expiresAt ?? null }, now);
  return {
    availability,
    url: availability.readable ? (row.artifacts?.[kind]?.url ?? null) : null,
    contentType: contentTypeFor(kind),
  };
}

/** A device's own reports, newest first. Served by the `{ deviceId, publishedAt: -1 }` index. */
export async function listDeviceReports(deviceId: string, limit = 100): Promise<PublicReport[]> {
  await db();
  const rows = await ReportModel.find({ deviceId })
    .select(PUBLIC_FIELDS)
    .sort({ publishedAt: -1 })
    .limit(Math.min(Math.max(limit, 1), 200))
    .lean<PublicRow[]>();
  return rows.map(toPublic);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export type SubmittedArtifact = { url: string };

export type PublishInput = {
  device: { id: string; publicId: string; claimedByUserId: string | null };
  title: string;
  summary: string;
  panel: string[];
  sourceCount: number;
  domainCount: number;
  citationsCheckedAt: Date | null;
  sources: PublicSource[];
  artifacts: Record<ArtifactKind, SubmittedArtifact>;
};

export type PublishResult =
  | { ok: true; report: PublicReport }
  | { ok: false; reason: 'unverified-artifact' | 'foreign-artifact' };

/**
 * Register three already-uploaded blobs as a published report.
 *
 * The two refusals are the whole security of this function, and they are
 * different checks answering different attacks:
 *
 *   `unverified-artifact` — `verifyBlob` ran `head()` against OUR store with
 *   OUR token. A URL pointing anywhere else does not resolve, so a caller
 *   cannot make the download route fetch a URL of their choosing from inside
 *   our network (CP §4 A10).
 *
 *   `foreign-artifact` — the pathname `head()` returned (the store's, never the
 *   client's claim) must sit under this device's own prefix. The upload-token
 *   route only ever mints a token for a pathname under the authenticated
 *   device's prefix, so a blob under `reports/<thisDevice>/` could only have
 *   been written by this device. Without this check a caller who learned
 *   another device's blob URL could register that file as their own report.
 *
 * Size and content type come from `head()` too — the client's claims about its
 * own upload are not persisted.
 */
export async function publishReport(input: PublishInput): Promise<PublishResult> {
  const verified: Partial<
    Record<ArtifactKind, { pathname: string; url: string; size: number; contentType: string }>
  > = {};

  for (const kind of ARTIFACT_KINDS) {
    const submitted = input.artifacts[kind];
    const blob = await verifyBlob(submitted.url);
    if (!blob) return { ok: false, reason: 'unverified-artifact' };
    if (!isOwnArtifactPathname(blob.pathname, input.device.publicId)) {
      return { ok: false, reason: 'foreign-artifact' };
    }
    verified[kind] = blob;
  }

  await db();
  const publishedAt = new Date();
  // Retention applies to anonymous reports only. A device already claimed to an
  // account publishes reports that never expire — claiming is what keeps them,
  // which is the sentence the expired page tells the reader (spec A4).
  const expiresAt = input.device.claimedByUserId
    ? null
    : expiryFrom(publishedAt, anonymousRetentionDays());

  const created = await ReportModel.create({
    slug: newReportSlug(),
    deviceId: input.device.id,
    userId: input.device.claimedByUserId,
    title: input.title,
    summary: input.summary,
    panel: input.panel,
    sourceCount: input.sourceCount,
    domainCount: input.domainCount,
    citationsCheckedAt: input.citationsCheckedAt,
    sources: input.sources,
    artifacts: {
      source: verified.source,
      distilled: verified.distilled,
      html: verified.html,
    },
    status: 'published',
    publishedAt,
    expiresAt,
  });

  // Built from what we just wrote rather than cast from the Mongoose document.
  // A `created.toObject() as unknown as PublicRow` would compile whatever the
  // schema actually contains, which is precisely the double-cast CP §1 warns
  // about — and here it would cast a document that DOES carry `artifacts` into
  // a type whose whole purpose is not carrying them.
  return {
    ok: true,
    report: {
      slug: created.slug,
      title: input.title,
      summary: input.summary,
      panel: input.panel,
      sourceCount: input.sourceCount,
      domainCount: input.domainCount,
      citationsCheckedAt: input.citationsCheckedAt,
      sources: input.sources,
      status: 'published',
      publishedAt,
      revokedAt: null,
      expiresAt,
    },
  };
}

/**
 * Withdraw a report. The deviceId is in the FILTER, so a device that does not
 * own this slug matches nothing and gets the same `false` as a device asking
 * about a slug that never existed — no ownership oracle.
 *
 * Idempotent by `status: 'published'`: revoking twice reports false the second
 * time without moving `revokedAt`, so the date the reader is shown stays the
 * date the publisher actually withdrew it.
 */
export async function revokeReport(deviceId: string, slug: string): Promise<boolean> {
  await db();
  const res = await ReportModel.updateOne(
    { slug, deviceId, status: 'published' },
    { $set: { status: 'revoked', revokedAt: new Date() } },
  );
  return res.modifiedCount === 1;
}

/**
 * Move a device's reports onto a signed-in account, and clear their expiry —
 * retention is for reports nobody has claimed. Returns how many moved.
 *
 * `DOS-cloud-sync` owns the `/claim` page; this is the call it makes.
 */
export async function claimDeviceReports(deviceId: string, userId: string): Promise<number> {
  await db();
  const res = await ReportModel.updateMany(
    { deviceId, userId: null },
    { $set: { userId, expiresAt: null } },
  );
  return res.modifiedCount;
}

// ---------------------------------------------------------------------------
// The public URL
// ---------------------------------------------------------------------------

/**
 * The shareable artifact. `REPORT_PUBLIC_BASE_URL` exists because the mock puts
 * report URLs on `dossier.fledgeling.app` while the app sits at
 * `app.dossier.fledgeling.app`, and ORCHESTRATOR.md records that neither host
 * resolved on 8 August 2026 (spec A10). Whatever `DOS-launch-prep` settles is an
 * env change, not a code change.
 */
export function reportPublicUrl(slug: string): string {
  // `||`, not `??`. A committed `.env.example` carries `REPORT_PUBLIC_BASE_URL=`
  // — present but empty — which `??` passes straight through, and the published
  // URL would come out as a bare `/r/<slug>` with no origin on it. CP §6.8 names
  // this exact trap.
  const base = process.env.REPORT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '';
  return `${base.replace(/\/+$/, '')}/r/${slug}`;
}
