import 'server-only';
import type { MarkdownArtifactKind, ReportOwner } from '@dossier/contract';
import { ReportModel, UserModel } from '../models';
import { db } from '../db';
import { anonymousRetentionDays, availabilityOf, expiryFrom, type ReportAvailability } from './availability';
import { newReportSlug } from './slug';
import { isOwnArtifactPathname } from './paths';
import { verifyBlob } from './blob';
import { ARTIFACT_KINDS, contentTypeFor, type ArtifactKind } from './artifacts';

// Every read here scopes its owner INTO the query filter rather than fetching
// and then comparing (CP §4 A01). `revokeReport` is the one that matters: a
// post-fetch `if (report.deviceId !== owner.id)` is the same code one early
// return away from being an IDOR, and there is no way to write that mistake if
// the owner is part of the filter.
//
// The owner is `@dossier/contract`'s `ReportOwner` — a paired device id and its
// fleet — rather than a device this app registered for itself. See
// `lib/devices.ts` for the arbitration that settled that.

/** The owner filter, in one place so no query can accidentally scope on half of it. */
export function ownedBy(owner: ReportOwner): { deviceId: string; fleetId: string } {
  return { deviceId: owner.id, fleetId: owner.fleetId };
}

/**
 * The FLEET read predicate — deliberately NOT a loosening of `ownedBy`.
 *
 * A report is owned by one *device*: `ownedBy` returns `{ deviceId, fleetId }`
 * and every query above and below filters on both, so a sibling Mac in the same
 * fleet does not match it. That is correct for writes and wrong for reads —
 * fleet-wide readability is the product (dispatch to whichever Mac is awake,
 * read the result on the phone), and a body route that served only the
 * publishing device would leave the Mac's Reports section exactly as unable to
 * read a sibling's report as it is today.
 *
 * So the widening is stated here, in its own function, used by one caller.
 * Widening `ownedBy` in place would have widened `revokeReport`,
 * `claimDeviceReports` and `listClaimableReports` at the same time — a read
 * change that silently becomes a write, delete and claim change. This function
 * exists so that cannot happen, and so the difference is one greppable name
 * rather than an absent key somebody has to notice.
 */
export function readableByFleet(fleetId: string): { fleetId: string } {
  return { fleetId };
}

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

export type LoadedBundleSource = {
  report: PublicReport;
  availability: ReportAvailability;
  /** One URL per artifact kind; every one is null unless the report is readable. */
  urls: Record<ArtifactKind, string | null>;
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

/**
 * The FLEET body loader: one artifact of one report, readable by any device in
 * the fleet that produced it.
 *
 * It is `loadArtifact` with `readableByFleet` added to the filter, and the
 * duplication is deliberate rather than a missing abstraction: the two differ in
 * exactly one predicate, and folding them into one function with an optional
 * scope argument would make the widest read in the product depend on a caller
 * remembering to pass a parameter. Two functions, two names, two call sites.
 *
 * The fleet id is NOT a caller's claim. It comes from `apps/api`'s
 * `DeviceCredentialGuard`, which reads it off the row the credential hashed to,
 * and crosses to this app inside an HMAC-signed body. No route anywhere takes a
 * fleet id a caller chose (CP §4 A01).
 *
 * A report in another fleet does not match the filter, so this returns `null`
 * and the caller answers 404 — the same answer a slug that never existed gets.
 * There is no branch that could tell the two apart, because no row was fetched
 * to compare against, so there is no ownership oracle to leak.
 *
 * `url` is left null unless the report is readable, exactly as `loadArtifact`
 * does it, running the same `availabilityOf`. Revocation and retention are
 * therefore enforced by this route without it re-deciding either (CP §4 A01) —
 * an expired report cannot become readable by having grown a new reader.
 */
export async function loadFleetArtifact(
  slug: string,
  kind: MarkdownArtifactKind,
  fleetId: string,
  now: Date,
): Promise<LoadedArtifact | null> {
  await db();
  const row = await ReportModel.findOne({ slug, ...readableByFleet(fleetId) })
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

/**
 * The mutation that claims a report set, as a value rather than an inline
 * literal.
 *
 * Acceptance A3 is "a claimed report set moves to the account and remains
 * readable at its old URL", and the whole of "at its old URL" is the fact that
 * `slug` is not in this object. That is a property worth asserting, and an
 * inline `$set` inside an `updateMany` is not assertable without a database —
 * so it is named, exported and tested (`claim.test.ts`).
 *
 * Clearing `expiresAt` is the other half: retention is for reports nobody has
 * claimed, and a claimed report that kept its expiry would 410 on the same URL
 * the account now owns.
 */
export function claimUpdate(userId: string): { userId: string; expiresAt: null } {
  return { userId, expiresAt: null };
}

/**
 * The bundle builder's loader: the metadata the source registry is rendered
 * from, plus all three artifact URLs, in one indexed query.
 *
 * `owner` is optional and, when present, goes INTO the filter rather than being
 * compared afterwards (CP §4 A01). The two callers need different rules and
 * both are correct: the browser route serves any report the public page would
 * render — that page already hands every artifact to anyone holding the link —
 * while the device route is an owner action, and an owner action that is not
 * owner-scoped is an IDOR waiting for its second endpoint.
 *
 * The URLs are left null unless the report is readable, exactly as
 * `loadArtifact` does, so a revoked report cannot be bundled by a caller that
 * ignored the availability state.
 */
export async function loadReportForBundle(
  slug: string,
  now: Date,
  owner?: ReportOwner,
): Promise<LoadedBundleSource | null> {
  await db();
  const filter = owner ? { slug, ...ownedBy(owner) } : { slug };
  const row = await ReportModel.findOne(filter)
    .select(`${PUBLIC_FIELDS} artifacts.source.url artifacts.distilled.url artifacts.html.url`)
    .lean<(PublicRow & { artifacts?: Partial<Record<ArtifactKind, { url?: string }>> }) | null>();
  if (!row) return null;

  const availability = availabilityOf({ status: row.status, expiresAt: row.expiresAt ?? null }, now);
  const urls = {} as Record<ArtifactKind, string | null>;
  for (const kind of ARTIFACT_KINDS) {
    urls[kind] = availability.readable ? (row.artifacts?.[kind]?.url ?? null) : null;
  }

  return { report: toPublic(row), availability, urls };
}

/** A device's own reports, newest first. Served by the `{ deviceId, publishedAt: -1 }` index. */
export async function listDeviceReports(owner: ReportOwner, limit = 100): Promise<PublicReport[]> {
  await db();
  const rows = await ReportModel.find(ownedBy(owner))
    .select(PUBLIC_FIELDS)
    .sort({ publishedAt: -1 })
    .limit(Math.min(Math.max(limit, 1), 200))
    .lean<PublicRow[]>();
  return rows.map(toPublic);
}

/**
 * The reports a claim would actually move: this device's, not yet on any
 * account.
 *
 * `userId: null` is in the FILTER rather than applied after the fetch, and that
 * is what makes the button honest (spec A9). The mock's panel says "Claim all
 * 14" — a count taken from `listDeviceReports` would include reports already
 * claimed on another visit, and the button would claim nine while promising
 * fourteen.
 */
export async function listClaimableReports(
  owner: ReportOwner,
  limit = 100,
): Promise<{ reports: PublicReport[]; total: number }> {
  await db();
  const filter = { ...ownedBy(owner), userId: null };
  // Counted separately rather than taken from the returned array's length: the
  // panel shows three rows and says "+ 11 more", so the total is a real total
  // and not the size of the page.
  const [rows, total] = await Promise.all([
    ReportModel.find(filter)
      .select(PUBLIC_FIELDS)
      .sort({ publishedAt: -1 })
      .limit(Math.min(Math.max(limit, 1), 200))
      .lean<PublicRow[]>(),
    ReportModel.countDocuments(filter),
  ]);
  return { reports: rows.map(toPublic), total };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export type SubmittedArtifact = { url: string };

export type PublishInput = {
  owner: ReportOwner;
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
 * The account that has claimed this device, if any.
 *
 * Read from the account rather than from the device, because `apps/api` owns
 * the device row and this app does not write to it (spec A6, re-sited by the
 * device arbitration). One indexed query on the publish path buys a single
 * source of truth for "are this device's reports kept or on a retention clock".
 */
async function claimingUserId(owner: ReportOwner): Promise<string | null> {
  const user = await UserModel.findOne({ claimedDeviceIds: owner.id })
    .select('_id')
    .lean<{ _id: unknown } | null>();
  return user ? String(user._id) : null;
}

/**
 * The address of the account that has claimed THIS DEVICE, or null.
 *
 * Deliberately narrower than `deliverBudgetNotice`, which resolves a whole
 * fleet to every account that has claimed anything in it. A budget notice is
 * news the fleet's owners should all hear; an export is a file, and a file goes
 * to the person whose device asked for it. Widening this to the fleet would
 * mail one member's research to another member's inbox.
 *
 * Null is a real answer — an unclaimed device has no address — and the caller
 * reports it as `unaddressable` rather than as a delivered send.
 */
export async function claimingAccountEmail(owner: ReportOwner): Promise<string | null> {
  await db();
  const user = await UserModel.findOne({ claimedDeviceIds: owner.id })
    .select('email')
    .lean<{ email?: string | null } | null>();
  return user?.email ?? null;
}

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
    if (!isOwnArtifactPathname(blob.pathname, input.owner.id)) {
      return { ok: false, reason: 'foreign-artifact' };
    }
    verified[kind] = blob;
  }

  await db();
  const publishedAt = new Date();
  // Retention applies to anonymous reports only. A device already claimed to an
  // account publishes reports that never expire — claiming is what keeps them,
  // which is the sentence the expired page tells the reader (spec A4).
  const userId = await claimingUserId(input.owner);
  const expiresAt = userId ? null : expiryFrom(publishedAt, anonymousRetentionDays());

  const created = await ReportModel.create({
    slug: newReportSlug(),
    deviceId: input.owner.id,
    fleetId: input.owner.fleetId,
    userId,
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
 * Withdraw a report. The owner is in the FILTER, so a device that does not own
 * this slug matches nothing and gets the same `false` as a device asking about
 * a slug that never existed — no ownership oracle.
 *
 * Idempotent by `status: 'published'`: revoking twice reports false the second
 * time without moving `revokedAt`, so the date the reader is shown stays the
 * date the publisher actually withdrew it.
 */
export async function revokeReport(owner: ReportOwner, slug: string): Promise<boolean> {
  await db();
  const res = await ReportModel.updateOne(
    { slug, ...ownedBy(owner), status: 'published' },
    { $set: { status: 'revoked', revokedAt: new Date() } },
  );
  return res.modifiedCount === 1;
}

/**
 * Move a device's reports onto a signed-in account, and clear their expiry —
 * retention is for reports nobody has claimed. Returns how many moved.
 *
 * The account also records the device, so reports the device publishes AFTER
 * claiming are kept too. Without that, claiming would keep today's reports and
 * silently put tomorrow's back on a 180-day clock.
 *
 * `DOS-cloud-sync` owns the `/claim` page; this is the call it makes.
 */
export async function claimDeviceReports(owner: ReportOwner, userId: string): Promise<number> {
  await db();
  const res = await ReportModel.updateMany(
    { ...ownedBy(owner), userId: null },
    { $set: claimUpdate(userId) },
  );
  // `$addToSet`, so claiming twice does not grow the array.
  await UserModel.updateOne({ _id: userId }, { $addToSet: { claimedDeviceIds: owner.id } });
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
