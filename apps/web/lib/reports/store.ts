import 'server-only';
import { db } from '../db';
import { ReportModel } from '../models';
import { type ArtifactKind } from './artifacts';
import { availabilityOf, anonymousRetentionDays, expiryFrom, type ReportAvailability } from './availability';
import { fetchArtifact, fetchArtifactText, verifyBlob, type ArtifactBody } from './blob';
import { isOwnArtifactPathname } from './paths';
import { newReportSlug } from './slug';

// The ONLY module that reads or writes ReportModel.
//
// Two rules are enforced structurally here rather than by discipline:
//
//   A3 — a reader never receives a blob URL. The exported `PublicReport` type
//        has no field that could carry one, so leaking a URL to a route is a
//        type error rather than a review catch. Bytes leave through
//        `openArtifact`, which returns a stream and never an address.
//
//   CP §4 A01 — existence, ownership and availability live in one mandatory
//        loader per access shape. The page and all three download routes call
//        the same `availabilityOf`, so a withdrawn report cannot be closed on
//        the page and still open on a download.
//
// Every owner-scoped query puts the owner in the FILTER, never in a post-fetch
// check (CP §4 A01).

export type PublicReportSource = {
  n: number;
  label: string;
  kind: string;
  live: boolean;
};

/** What a reader may be told. Deliberately carries no pathname and no URL. */
export type PublicReport = {
  slug: string;
  title: string;
  summary: string;
  panel: string[];
  sourceCount: number;
  domainCount: number;
  citationsCheckedAt: Date | null;
  sources: PublicReportSource[];
  publishedAt: Date;
  revokedAt: Date | null;
  expiresAt: Date | null;
};

type StoredArtifact = { pathname: string; url: string; size: number; contentType: string };

type StoredReport = {
  slug: string;
  title: string;
  summary: string;
  panel?: string[];
  sourceCount?: number;
  domainCount?: number;
  citationsCheckedAt?: Date | null;
  sources?: PublicReportSource[];
  status: 'published' | 'revoked';
  publishedAt: Date;
  revokedAt?: Date | null;
  expiresAt?: Date | null;
  artifacts: Record<ArtifactKind, StoredArtifact>;
};

function toPublic(doc: StoredReport): PublicReport {
  return {
    slug: doc.slug,
    title: doc.title,
    summary: doc.summary,
    panel: doc.panel ?? [],
    sourceCount: doc.sourceCount ?? 0,
    domainCount: doc.domainCount ?? 0,
    citationsCheckedAt: doc.citationsCheckedAt ?? null,
    sources: doc.sources ?? [],
    publishedAt: doc.publishedAt,
    revokedAt: doc.revokedAt ?? null,
    expiresAt: doc.expiresAt ?? null,
  };
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

export type PublishInput = {
  deviceId: string;
  devicePublicId: string;
  claimedByUserId: string | null;
  title: string;
  summary: string;
  panel: string[];
  sourceCount: number;
  domainCount: number;
  citationsCheckedAt: Date | null;
  sources: PublicReportSource[];
  /** One blob URL per kind, as returned to the client by the upload. */
  artifactUrls: Record<ArtifactKind, string>;
};

export type PublishResult =
  | { ok: true; slug: string; expiresAt: Date | null }
  | { ok: false; reason: 'artifact-unverified' };

/**
 * Register three already-uploaded blobs as a published report.
 *
 * The client's claimed sizes and content types are never trusted: `verifyBlob`
 * asks our own store what is actually there. And every pathname must sit under
 * the publishing device's own prefix, so a device cannot register a file it did
 * not upload — the compliance point the spec's §5 raised.
 */
export async function publishReport(input: PublishInput): Promise<PublishResult> {
  await db();

  const kinds = Object.keys(input.artifactUrls) as ArtifactKind[];
  const verified: Partial<Record<ArtifactKind, StoredArtifact>> = {};

  for (const kind of kinds) {
    const url = input.artifactUrls[kind];
    const blob = await verifyBlob(url);
    if (!blob) return { ok: false, reason: 'artifact-unverified' };
    if (!isOwnArtifactPathname(blob.pathname, input.devicePublicId)) {
      return { ok: false, reason: 'artifact-unverified' };
    }
    verified[kind] = blob;
  }

  const publishedAt = new Date();
  // Retention applies to anonymous reports only. A device already attached to an
  // account publishes reports that do not expire (spec A4, A6).
  const expiresAt = input.claimedByUserId
    ? null
    : expiryFrom(publishedAt, anonymousRetentionDays());

  const slug = newReportSlug();
  await ReportModel.create({
    slug,
    deviceId: input.deviceId,
    userId: input.claimedByUserId,
    title: input.title,
    summary: input.summary,
    panel: input.panel,
    sourceCount: input.sourceCount,
    domainCount: input.domainCount,
    citationsCheckedAt: input.citationsCheckedAt,
    sources: input.sources,
    artifacts: verified,
    status: 'published',
    publishedAt,
    expiresAt,
  });

  return { ok: true, slug, expiresAt };
}

// ---------------------------------------------------------------------------
// Reading — the public page and the download routes
// ---------------------------------------------------------------------------

export type ReportPageLoad =
  | { found: false }
  | {
      found: true;
      availability: ReportAvailability;
      report: PublicReport;
      /** The distilled markdown, or null when unreadable or unfetchable. */
      markdown: string | null;
      /** True when the report is readable but its prose could not be fetched. */
      degraded: boolean;
    };

/**
 * Load everything the public page needs, including the prose.
 *
 * The blob fetch happens inside this boundary on purpose: the route renders a
 * document and never learns an address (A3).
 */
export async function loadReportPage(slug: string, now: Date): Promise<ReportPageLoad> {
  await db();
  const doc = await ReportModel.findOne({ slug }).lean<StoredReport | null>();
  if (!doc) return { found: false };

  const availability = availabilityOf({ status: doc.status, expiresAt: doc.expiresAt }, now);
  const report = toPublic(doc);
  if (!availability.readable) {
    return { found: true, availability, report, markdown: null, degraded: false };
  }

  const markdown = await fetchArtifactText(doc.artifacts.distilled.url).catch(() => null);
  return { found: true, availability, report, markdown, degraded: markdown === null };
}

export type ArtifactOpen =
  | { found: false }
  | { found: true; availability: ReportAvailability; body: null }
  | { found: true; availability: ReportAvailability; body: ArtifactBody };

/** Open an artifact's bytes for proxying, behind the same availability gate. */
export async function openArtifact(
  slug: string,
  kind: ArtifactKind,
  now: Date,
): Promise<ArtifactOpen> {
  await db();
  const doc = await ReportModel.findOne({ slug }).lean<StoredReport | null>();
  if (!doc) return { found: false };

  const availability = availabilityOf({ status: doc.status, expiresAt: doc.expiresAt }, now);
  if (!availability.readable) return { found: true, availability, body: null };

  const body = await fetchArtifact(doc.artifacts[kind].url).catch(() => null);
  if (!body) return { found: true, availability, body: null };
  return { found: true, availability, body };
}

// ---------------------------------------------------------------------------
// Owner operations — every filter carries the owner
// ---------------------------------------------------------------------------

export type DeviceReportSummary = {
  slug: string;
  title: string;
  summary: string;
  status: 'published' | 'revoked';
  publishedAt: Date;
  expiresAt: Date | null;
};

export async function listDeviceReports(deviceId: string): Promise<DeviceReportSummary[]> {
  await db();
  const docs = await ReportModel.find({ deviceId })
    .sort({ publishedAt: -1 })
    .limit(200)
    .lean<StoredReport[]>();
  return docs.map((d) => ({
    slug: d.slug,
    title: d.title,
    summary: d.summary,
    status: d.status,
    publishedAt: d.publishedAt,
    expiresAt: d.expiresAt ?? null,
  }));
}

/**
 * Withdraw a report.
 *
 * `deviceId` is in the filter, so another device's slug simply matches nothing
 * and the caller gets the same "not found" a nonexistent slug gets — no oracle
 * telling a stranger that a slug exists but belongs to somebody else.
 */
export async function revokeReport(slug: string, deviceId: string): Promise<boolean> {
  await db();
  const res = await ReportModel.updateOne(
    { slug, deviceId, status: 'published' },
    { $set: { status: 'revoked', revokedAt: new Date() } },
  );
  return res.matchedCount > 0;
}

/** Move a device's reports to an account, and stop the retention clock (A4, A6). */
export async function claimDeviceReports(deviceId: string, userId: string): Promise<number> {
  await db();
  const res = await ReportModel.updateMany(
    { deviceId },
    { $set: { userId, expiresAt: null } },
  );
  return res.modifiedCount;
}

/**
 * The URL every other client links out to.
 *
 * `REPORT_PUBLIC_BASE_URL` first, so the published host can follow whatever
 * DOS-launch-prep settles without a code change (A10); the request's own origin
 * otherwise. `||` rather than `??` because a present-but-empty env key is the
 * common case in a committed `.env.example` (CP §6.8).
 */
export function publicReportUrl(slug: string, requestOrigin?: string): string {
  const base =
    process.env.REPORT_PUBLIC_BASE_URL || requestOrigin || process.env.NEXT_PUBLIC_APP_URL || '';
  return `${base.replace(/\/+$/, '')}/r/${slug}`;
}
