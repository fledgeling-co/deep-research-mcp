import 'server-only';
import { ReportModel } from '../models';
import { db } from '../db';
import { availabilityOf } from './availability';
import { ARTIFACT_KINDS, type ArtifactKind } from './artifacts';

// The reclaim path for expired report blobs. `DOS-reports` deferred 4:
// *"expiry is enforced at read time, so the rule is correct even if no sweeper
// ever runs, but expired blobs are never reclaimed and will accrue storage
// cost."*
//
// ## This is a COST mechanism and it holds no correctness
//
// Deleting this file would change nothing about what a reader can read. That is
// not a hope, it is the shape: eligibility is decided by `availabilityOf` —
// imported from the same module every read path calls — so this sweep is
// strictly DOWNSTREAM of the read-time rule rather than a second copy of it.
// There is no comparison against `expiresAt` written here.
//
// ## The retention number does not appear in this file, and cannot
//
// The brief asks that `DR-0001`'s provisional 180 days not be hardened into a
// sweeper. It is stronger than that here: this file reads no retention number
// at all. `anonymousRetentionDays()` has exactly one production caller —
// `publishReport`, which stamps each report's own `expiresAt` — and this sweep
// reads that stored value through `availabilityOf`. Changing the env var can
// therefore never disagree with what the sweeper does, because the sweeper has
// never seen it.
//
// **Note for `DR-0001`:** that record's "Reversal cost" section says changing
// the number *"changes already-published reports too — in both directions"*.
// That is not what the code does. `expiresAt` is stamped at publication, so a
// change reaches reports published afterwards and no others. What IS evaluated
// at read time is the comparison, which is the part that matters — it is why
// the rule holds with no sweeper. The retroactivity claim is a doc-level error
// and is recorded in `DR-0003` rather than corrected here, because the number
// and its record are the owner's.
//
// ## Order, and which orphan is the survivable one
//
// **Bytes first, then the record.** A sweep that dies between the two leaves a
// record whose `artifacts.*.url` names bytes that are gone — survivable, for
// three independent reasons and it needs only one:
//
// 1. The report is expired, so every read path returns 410 before it reaches
//    the URL.
// 2. The record is still found by the same query, so the NEXT sweep finishes
//    the job. `del` on an absent blob does not throw.
// 3. If the window is later lengthened and the report becomes readable again,
//    the dangling URL lands in the honest 502 card `DOS-reports` A14 built.
//
// The other order — record first, then bytes — leaves bytes in Blob storage
// that nothing points at: unreachable, unenumerable, and the exact cost this
// feature exists to remove, made permanent and now invisible. That is the one
// that cannot be recovered from, which is why it is not the one chosen.

export type SweepResult = {
  /** Reports examined — the eligible set, not the whole collection. */
  scanned: number;
  /** Reports whose bytes are now gone and whose tombstone is written. */
  reportsSwept: number;
  /** Individual blobs deleted. Three per report, unless one was already gone. */
  blobsDeleted: number;
  /** Reports that could not be completed this time and are left for the next sweep. */
  failures: number;
};

/** Days past expiry that bytes are held. Provisional — see `DR-0003`. */
const DEFAULT_BLOB_GRACE_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// A plain record rather than `NodeJS.ProcessEnv`: this app augments ProcessEnv
// with a required `NODE_ENV`, so a case passing `{}` would not type-check — and
// a named-key shape trips TypeScript's weak-type check against ProcessEnv in
// the other direction. A record satisfies both ends.
export function blobGraceMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.REPORT_BLOB_GRACE_DAYS;
  if (!raw) return DEFAULT_BLOB_GRACE_DAYS * MS_PER_DAY;
  const days = Number.parseInt(raw, 10);
  // A nonsense value falls back to the default rather than to zero, for the
  // reason `anonymousRetentionDays` does the same: a typo must never be able to
  // delete something sooner than the stated policy would.
  return (Number.isFinite(days) && days >= 0 ? days : DEFAULT_BLOB_GRACE_DAYS) * MS_PER_DAY;
}

/**
 * The rows a sweep may consider, in a shape the store and a test both use.
 *
 * Only what eligibility needs. In particular it does NOT carry the report's
 * title, summary or owner — a sweep has no reader and no tenant.
 */
export type SweepCandidate = {
  slug: string;
  status: 'published' | 'revoked';
  expiresAt: Date | null;
  urls: string[];
};

/**
 * Is this report's storage reclaimable right now?
 *
 * Two tests, and the first is not ours: `availabilityOf` decides what `expired`
 * means, ranking revocation above it. A **revoked** report is therefore never
 * swept — revocation is not expiry, its bytes are not governed by the retention
 * clock, and a publisher who withdrew a report has said nothing about how long
 * it is kept. A **claimed** report (`expiresAt: null`) is never swept either,
 * because claiming is what removes the clock (`DR-0001`).
 */
export function isReclaimable(report: SweepCandidate, now: Date, graceMs: number): boolean {
  if (availabilityOf({ status: report.status, expiresAt: report.expiresAt }, now).state !== 'expired')
    return false;
  // Narrowed by the check above: `expired` is only reachable with an
  // `expiresAt`. Kept explicit so a future change to `availabilityOf` cannot
  // turn this into a comparison against `null`.
  if (report.expiresAt === null) return false;
  return report.expiresAt.getTime() + graceMs <= now.getTime();
}

/** What a sweep needs from the world, so the policy above it can stay pure. */
export type SweepCollaborators = {
  now: Date;
  /**
   * How long past `expiresAt` the bytes are held.
   *
   * `DR-0001` records that the retention number is one env var and reversible.
   * Deleting bytes the instant a report expires would make that reversal
   * cosmetic on the day it is most likely to be exercised — so the bytes
   * outlive the readability by this much. Inside the grace a lengthened window
   * restores the report completely; outside it, the report is readable again
   * and its bytes are not, which is `DOS-reports` A14's 502 card.
   */
  graceMs: number;
  /** Delete one blob by URL. Idempotent — an absent blob is not an error. */
  deleteBlob: (url: string) => Promise<void>;
  /** Write the tombstone. Called only after every byte for that report is gone. */
  markSwept: (slug: string, at: Date) => Promise<void>;
};

/**
 * The policy, over candidates somebody else fetched.
 *
 * Separated from the query because this app has no in-memory Mongo by design —
 * `lib/` unit tests cover pure logic and anything needing a database is
 * Playwright's job (BP §15, and `vitest.config.ts` says so). A database round
 * trip would assert that Mongo applied a `$set`; this shape lets the cases
 * assert the things that could actually be got wrong — the order of the two
 * writes, what a crash between them leaves behind, and what is never eligible.
 */
export async function sweepCandidates(
  candidates: SweepCandidate[],
  deps: SweepCollaborators,
): Promise<SweepResult> {
  const result: SweepResult = { scanned: 0, reportsSwept: 0, blobsDeleted: 0, failures: 0 };

  for (const report of candidates) {
    if (!isReclaimable(report, deps.now, deps.graceMs)) continue;
    result.scanned += 1;

    try {
      // Every byte, before the record is touched at all. A throw here leaves
      // the tombstone unwritten, which is what makes the report eligible again
      // on the next sweep — and re-deleting an absent blob is a no-op.
      for (const url of report.urls) {
        await deps.deleteBlob(url);
        result.blobsDeleted += 1;
      }

      // Only now. The tombstone means "the bytes for this report are gone", and
      // writing it before they are would be the claim that cannot be recovered
      // from.
      await deps.markSwept(report.slug, deps.now);
      result.reportsSwept += 1;
    } catch {
      // One report that cannot be reclaimed must not abandon the batch, and
      // nothing here may fail a run, a notice or a report read
      // (`DOS-delivery-observability` A14). Counted, not thrown, and never
      // logged with a slug — a count is what an operator needs and a slug is a
      // capability.
      result.failures += 1;
    }
  }

  return result;
}

/**
 * Reclaim the bytes of reports that expired long enough ago.
 *
 * The thin binding: a bounded query, then `sweepCandidates`. The query narrows
 * to published, unswept, clocked reports whose expiry is old enough; it does
 * NOT decide eligibility, because a filter that decided eligibility in Mongo
 * would be the second copy of the read-time rule this file exists not to be.
 */
export async function sweepExpiredArtifacts(input: {
  now: Date;
  /** How many reports one sweep may take. Bounded per CP §6.14. */
  limit: number;
  graceMs: number;
  deleteBlob: (url: string) => Promise<void>;
}): Promise<SweepResult> {
  await db();

  const cutoff = new Date(input.now.getTime() - input.graceMs);
  const rows = await ReportModel.find(
    {
      status: 'published',
      artifactsPurgedAt: null,
      expiresAt: { $ne: null, $lte: cutoff },
    },
    { slug: 1, status: 1, expiresAt: 1, artifacts: 1, _id: 0 },
  )
    .sort({ expiresAt: 1 })
    .limit(input.limit)
    .lean<
      {
        slug: string;
        status: 'published' | 'revoked';
        expiresAt: Date | null;
        artifacts?: Partial<Record<ArtifactKind, { url?: string }>>;
      }[]
    >();

  const candidates: SweepCandidate[] = rows.map((row) => ({
    slug: row.slug,
    status: row.status,
    expiresAt: row.expiresAt ?? null,
    urls: ARTIFACT_KINDS.flatMap((kind) => {
      const url = row.artifacts?.[kind]?.url;
      return typeof url === 'string' && url.length > 0 ? [url] : [];
    }),
  }));

  return sweepCandidates(candidates, {
    now: input.now,
    graceMs: input.graceMs,
    deleteBlob: input.deleteBlob,
    markSwept: async (slug, at) => {
      await ReportModel.updateOne({ slug }, { $set: { artifactsPurgedAt: at } }).exec();
    },
  });
}
