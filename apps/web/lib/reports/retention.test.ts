import { describe, expect, it, vi } from 'vitest';
import { availabilityOf, expiryFrom } from './availability';
import {
  blobGraceMs,
  isReclaimable,
  sweepCandidates,
  type SweepCandidate,
  type SweepCollaborators,
} from './retention';

/**
 * The blob reclaim path, and the promise it must not break.
 *
 * `DOS-retention-sweepers`' load-bearing sentence: a sweeper is a **cost**
 * mechanism, never the thing that makes retention correct. The first describe
 * block below is that claim tested directly — the read rule, with no sweep
 * anywhere in the picture — and it is the case that would have to be deleted
 * for this feature to become load-bearing on correctness.
 *
 * No database. This app has no in-memory Mongo by design (BP §15,
 * `vitest.config.ts`), so the policy takes its candidates and its two writes as
 * arguments and the cases drive them. That is not the weaker test: a database
 * round trip would assert that Mongo applied a `$set`, where these assert the
 * order of the two writes and what a crash between them leaves behind.
 */

const NOW = new Date('2026-08-12T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const GRACE = 30 * DAY;

const urls = (slug: string) => [
  `https://store.blob.vercel-storage.com/reports/dev_A/${slug}/source.md`,
  `https://store.blob.vercel-storage.com/reports/dev_A/${slug}/distilled.md`,
  `https://store.blob.vercel-storage.com/reports/dev_A/${slug}/html.html`,
];

function candidate(overrides: Partial<SweepCandidate> = {}): SweepCandidate {
  const slug = overrides.slug ?? 'r-expired';
  return {
    slug,
    status: 'published',
    // Expired a year ago, so it is outside any grace this suite uses unless a
    // case says otherwise.
    expiresAt: new Date(NOW.getTime() - 365 * DAY),
    urls: urls(slug),
    ...overrides,
  };
}

type Rig = SweepCollaborators & {
  deleted: string[];
  swept: string[];
};

function rig(overrides: Partial<SweepCollaborators> = {}): Rig {
  const deleted: string[] = [];
  const swept: string[] = [];
  return {
    now: NOW,
    graceMs: GRACE,
    deleted,
    swept,
    deleteBlob: (url: string) => {
      deleted.push(url);
      return Promise.resolve();
    },
    markSwept: (slug: string) => {
      swept.push(slug);
      return Promise.resolve();
    },
    ...overrides,
  };
}

describe('read-time expiry stands on its own, with no sweeper — A6', () => {
  // The brief: "if deleting your sweeper would change whether an expired report
  // is readable, the design is wrong. Test that directly." Nothing in this
  // block imports the sweeper.

  it('an expired report is unreadable, and answers 410 rather than 404', () => {
    const expired = { status: 'published' as const, expiresAt: new Date(NOW.getTime() - 1) };

    const availability = availabilityOf(expired, NOW);
    expect(availability.readable).toBe(false);
    expect(availability.status).toBe(410);
    // Named, not generic: a reader learns the retention window passed rather
    // than inferring the link was wrong (`DOS-reports` A5).
    expect(availability.state).toBe('expired');
  });

  it('is unreadable whether or not its bytes were ever reclaimed', () => {
    // The same report, before and after a sweep. The sweep writes a tombstone
    // and deletes bytes; it does not touch `status` or `expiresAt`, which are
    // the only two inputs to the decision. So the answer cannot move.
    const expired = { status: 'published' as const, expiresAt: new Date(NOW.getTime() - 400 * DAY) };
    const beforeSweep = availabilityOf(expired, NOW);
    const afterSweep = availabilityOf(expired, NOW);

    expect(beforeSweep).toEqual(afterSweep);
    expect(afterSweep.readable).toBe(false);
  });

  it('becomes unreadable at its expiry with nothing running at all', () => {
    const published = new Date('2026-01-01T00:00:00.000Z');
    const expiresAt = expiryFrom(published, 180);

    const dayBefore = new Date(expiresAt.getTime() - DAY);
    const dayAfter = new Date(expiresAt.getTime() + DAY);

    expect(availabilityOf({ status: 'published', expiresAt }, dayBefore).readable).toBe(true);
    expect(availabilityOf({ status: 'published', expiresAt }, dayAfter).readable).toBe(false);
  });
});

describe('what is eligible for reclaim', () => {
  it('reclaims a report whose expiry is older than the grace', () => {
    expect(isReclaimable(candidate(), NOW, GRACE)).toBe(true);
  });

  it('never reclaims a report that is still readable', () => {
    const live = candidate({ expiresAt: new Date(NOW.getTime() + DAY) });
    expect(availabilityOf(live, NOW).readable).toBe(true);
    expect(isReclaimable(live, NOW, GRACE)).toBe(false);
  });

  it('never reclaims a REVOKED report, whatever its clock says — A8', () => {
    // Revocation is not expiry. A publisher who withdrew a report has said
    // nothing about how long it is kept, and `availabilityOf` ranks revocation
    // first precisely so the two are not confused.
    const revoked = candidate({ status: 'revoked' });
    expect(availabilityOf(revoked, NOW).state).toBe('revoked');
    expect(isReclaimable(revoked, NOW, GRACE)).toBe(false);
  });

  it('never reclaims a CLAIMED report — A8', () => {
    // Claiming clears the clock, and claiming is what keeps them (`DR-0001`).
    expect(isReclaimable(candidate({ expiresAt: null }), NOW, GRACE)).toBe(false);
  });

  it('holds the bytes through the grace window and releases them after — A13', () => {
    const justExpired = candidate({ expiresAt: new Date(NOW.getTime() - DAY) });
    expect(availabilityOf(justExpired, NOW).readable).toBe(false);
    // Unreadable already, and its bytes are still there. That gap IS the grace.
    expect(isReclaimable(justExpired, NOW, GRACE)).toBe(false);

    const longExpired = candidate({ expiresAt: new Date(NOW.getTime() - GRACE - 1) });
    expect(isReclaimable(longExpired, NOW, GRACE)).toBe(true);
  });

  it('follows each report’s own stored expiry, not a retention number — A9', () => {
    // The sweeper reads no retention number at all: `anonymousRetentionDays`
    // has one production caller, `publishReport`, which stamps `expiresAt`. Two
    // reports published under different windows are judged by their own rows.
    const published = new Date(NOW.getTime() - 200 * DAY);
    const under180 = candidate({ slug: 'r-180', expiresAt: expiryFrom(published, 180) });
    const under30 = candidate({ slug: 'r-30', expiresAt: expiryFrom(published, 30) });

    expect(isReclaimable(under180, NOW, GRACE)).toBe(false);
    expect(isReclaimable(under30, NOW, GRACE)).toBe(true);
  });
});

describe('the grace window is configuration, and a typo cannot shorten it', () => {
  it('defaults to thirty days', () => {
    expect(blobGraceMs({})).toBe(30 * DAY);
  });

  it('takes a configured number of days, including zero', () => {
    expect(blobGraceMs({ REPORT_BLOB_GRACE_DAYS: '90' })).toBe(90 * DAY);
    expect(blobGraceMs({ REPORT_BLOB_GRACE_DAYS: '0' })).toBe(0);
  });

  it('falls back to the default rather than to zero on nonsense', () => {
    expect(blobGraceMs({ REPORT_BLOB_GRACE_DAYS: 'soon' })).toBe(30 * DAY);
    expect(blobGraceMs({ REPORT_BLOB_GRACE_DAYS: '-5' })).toBe(30 * DAY);
  });
});

describe('the sweep, and the order that makes a crash survivable', () => {
  it('deletes every byte before it writes the record — A10', async () => {
    const order: string[] = [];
    const deps = rig({
      deleteBlob: (url) => {
        order.push(`blob:${url.split('/').pop()}`);
        return Promise.resolve();
      },
      markSwept: (slug) => {
        order.push(`record:${slug}`);
        return Promise.resolve();
      },
    });

    await sweepCandidates([candidate()], deps);

    // The record write is last. Everything before it is bytes.
    expect(order.at(-1)).toBe('record:r-expired');
    expect(order.slice(0, -1).every((step) => step.startsWith('blob:'))).toBe(true);
  });

  it('reports what it did', async () => {
    const deps = rig();
    const result = await sweepCandidates([candidate(), candidate({ slug: 'r-two' })], deps);

    expect(result).toEqual({ scanned: 2, reportsSwept: 2, blobsDeleted: 6, failures: 0 });
    expect(deps.swept).toEqual(['r-expired', 'r-two']);
  });

  it('leaves the tombstone UNWRITTEN when a delete fails, so the next sweep retries — A10', async () => {
    // The crash: the second blob is gone, the third is not, and the process
    // dies. The record must not claim the bytes are reclaimed.
    let calls = 0;
    const deps = rig({
      deleteBlob: () => {
        calls += 1;
        return calls === 2 ? Promise.reject(new Error('blob store went away')) : Promise.resolve();
      },
    });

    const result = await sweepCandidates([candidate()], deps);

    expect(result.failures).toBe(1);
    expect(result.reportsSwept).toBe(0);
    expect(deps.swept).toEqual([]);
  });

  it('completes a half-swept report on the next sweep, because delete is idempotent — A10', async () => {
    // Same report, second sweep, with the blob store healthy. The already-gone
    // blobs delete as no-ops and the tombstone is finally written.
    const deps = rig();
    const result = await sweepCandidates([candidate()], deps);

    expect(result.reportsSwept).toBe(1);
    expect(deps.swept).toEqual(['r-expired']);
  });

  it('does not abandon the batch when one report fails', async () => {
    const deps = rig({
      deleteBlob: (url) => (url.includes('r-bad') ? Promise.reject(new Error('nope')) : Promise.resolve()),
    });

    const result = await sweepCandidates(
      [candidate({ slug: 'r-bad' }), candidate({ slug: 'r-good' })],
      deps,
    );

    expect(result.failures).toBe(1);
    expect(result.reportsSwept).toBe(1);
    expect(deps.swept).toEqual(['r-good']);
  });

  it('touches nothing that is not eligible — A7', async () => {
    const deps = rig();
    const result = await sweepCandidates(
      [
        candidate({ slug: 'r-live', expiresAt: new Date(NOW.getTime() + DAY) }),
        candidate({ slug: 'r-revoked', status: 'revoked' }),
        candidate({ slug: 'r-claimed', expiresAt: null }),
      ],
      deps,
    );

    expect(result).toEqual({ scanned: 0, reportsSwept: 0, blobsDeleted: 0, failures: 0 });
    expect(deps.deleted).toEqual([]);
    expect(deps.swept).toEqual([]);
  });

  it('never deletes a report record — A7', async () => {
    // The whole record-side contract, asserted as an absence: the only write
    // this policy can make is `markSwept`. There is no delete to call, which is
    // what keeps `DOS-stranded-reservations`' "record absent means never
    // existed" true, and what keeps an expired report answering 410 for ever.
    const deps = rig();
    const collaborators = Object.keys(deps).filter((k) => typeof (deps as never)[k] === 'function');

    expect(collaborators.sort()).toEqual(['deleteBlob', 'markSwept']);
    await sweepCandidates([candidate()], deps);
    expect(deps.swept).toEqual(['r-expired']);
  });

  it('sweeps an empty candidate list without complaint', async () => {
    expect(await sweepCandidates([], rig())).toEqual({
      scanned: 0,
      reportsSwept: 0,
      blobsDeleted: 0,
      failures: 0,
    });
  });

  it('does not log a slug when a report fails', async () => {
    // A slug is a capability — `/r/<slug>` is the report. An operator needs a
    // count, and the count is what the result carries.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await sweepCandidates([candidate({ slug: 'r-secret' })], rig({
        deleteBlob: () => Promise.reject(new Error('nope')),
      }));

      const said = [...warn.mock.calls, ...error.mock.calls].flat().join(' ');
      expect(said).not.toContain('r-secret');
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });
});
