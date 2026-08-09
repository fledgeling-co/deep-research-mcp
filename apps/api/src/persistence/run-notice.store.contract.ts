import {
  NOTICE_CLAIM_LEASE_MS,
  NOTICE_DEATH_REASONS,
  NOTICE_RETRY_BASE_MS,
  type NoticeDeathReason,
} from '@dossier/contract';
import type { NewRunNotice, RunNoticeStore } from '../runs/ports';

/**
 * One suite, two adapters — the outbox.
 *
 * Written for the same reason `run.stores.contract.ts` was: the two stores must
 * be interchangeable, and the only way that is a checked claim rather than an
 * intention is to execute the cases twice. It matters more here than for runs,
 * because the free tier runs the memory adapter for real — a Mac talking to a
 * phone on the same LAN has no database — so a claim that leased in Mongo and
 * did not in memory would be a delivered-twice bug that only ever appeared on
 * the configuration with no server to look at.
 *
 * Every case exists because a plausible adapter gets it wrong: a claim that
 * reads before it writes hands one notice to two sweepers, a `.lean()` read
 * returns `_id`, a `$set` casts the caller's object in place
 * (`DOS-run-persistence` §8.1), and a store that filtered by fleet after the
 * fetch reads fine until someone adds a route.
 */

export type NoticeHarness = {
  /** Yields an empty store. Called before every case, so no case sees another's rows. */
  fresh: () => Promise<RunNoticeStore>;
};

const FLEET = 'fleet-a';
const OTHER_FLEET = 'fleet-b';
const NOW = 1_700_000_000_000;

export function makeNotice(overrides: Partial<NewRunNotice> = {}): NewRunNotice {
  return {
    fleetId: FLEET,
    runId: 'run_1',
    kind: 'question',
    title: 'A question about your research',
    body: 'Should self-hosted deployments be in scope?',
    deviceIds: ['device-mac-1', 'device-iphone-1'],
    createdAt: NOW,
    ...overrides,
  };
}

export function describeRunNoticeStoreContract(label: string, harness: NoticeHarness): void {
  describe(`the run notice outbox (${label})`, () => {
    let store: RunNoticeStore;

    beforeEach(async () => {
      store = await harness.fresh();
    });

    /**
     * An append is a CLAIM. The obvious shape — unsent, unattempted, due now —
     * is wrong: the only caller appends a notice it is about to send, so a drain
     * sweeping in that window would find it due and deliver it twice.
     */
    it('appends a notice already claimed by the caller about to send it', async () => {
      const stored = await store.append(makeNotice());

      expect(stored).toMatchObject({
        fleetId: FLEET,
        runId: 'run_1',
        kind: 'question',
        deviceIds: ['device-mac-1', 'device-iphone-1'],
        attempts: 1,
        nextAttemptAt: NOW + NOTICE_CLAIM_LEASE_MS,
        sentAt: null,
        deadAt: null,
        deadReason: null,
        lastError: null,
      });
      expect(stored.id).toEqual(expect.any(String));
      expect(stored.id.length).toBeGreaterThan(0);
    });

    // The port carries no notice id and dedupe is not one of its guarantees. A
    // store that collapsed two notices on one run would silently drop the second
    // interview prompt.
    it('records one row per notice rather than collapsing a run to one', async () => {
      const a = await store.append(makeNotice({ body: 'first' }));
      const b = await store.append(makeNotice({ body: 'second' }));

      expect(a.id).not.toBe(b.id);
      await expect(store.listByFleet(FLEET, 10)).resolves.toHaveLength(2);
    });

    it('returns nothing that Mongo alone would add', async () => {
      const stored = await store.append(makeNotice());
      const [read] = await store.listByFleet(FLEET, 10);

      // `_id` is the one `.lean()` returns and the memory store never produces.
      // Two stores that differ by a key are not interchangeable, whatever the
      // service layer happens to map away today.
      expect(Object.keys(read ?? {}).sort()).toEqual(Object.keys(stored).sort());
      expect(read).not.toHaveProperty('_id');
    });

    /**
     * The `$set`-casts-in-place defect `DOS-run-persistence` found on the run
     * store, asserted on this one before it can be found the same way: after a
     * write the caller still holding its own object must find it unchanged.
     */
    it('does not mutate the notice it was given', async () => {
      const input = makeNotice();
      const before = structuredClone(input);
      await store.append(input);

      expect(input).toEqual(before);
    });

    it('scopes a fleet read to that fleet, in the query', async () => {
      await store.append(makeNotice());
      await store.append(makeNotice({ fleetId: OTHER_FLEET }));

      const mine = await store.listByFleet(FLEET, 10);
      expect(mine).toHaveLength(1);
      expect(mine[0]?.fleetId).toBe(FLEET);
    });

    it('bounds a fleet read by the limit it was given', async () => {
      for (let i = 0; i < 4; i += 1) await store.append(makeNotice({ runId: `run_${i}` }));

      await expect(store.listByFleet(FLEET, 2)).resolves.toHaveLength(2);
    });

    // ── claiming ─────────────────────────────────────────────────────────────

    it('does not offer a freshly appended notice to a drain', async () => {
      await store.append(makeNotice());

      // The window the append-is-a-claim rule exists for: the inline send is in
      // flight and a sweep must not deliver the same notice underneath it.
      await expect(store.claimDue(NOW, 10)).resolves.toHaveLength(0);
    });

    it('claims a due notice and counts the attempt', async () => {
      const stored = await store.append(makeNotice());
      await store.reschedule(stored.id, NOW, 'stream reset');

      const [claimed] = await store.claimDue(NOW, 10);
      expect(claimed?.attempts).toBe(2);
    });

    /**
     * The whole of "two drains do not send one notice twice", and the reason
     * the claim has to be one operation: a second sweeper running the identical
     * query at the same instant must find nothing, because the first one's
     * write moved the row out of the filter rather than merely intending to.
     */
    it('leases a claim, so an immediate second claim finds nothing', async () => {
      const stored = await store.append(makeNotice());
      await store.reschedule(stored.id, NOW, null);

      const first = await store.claimDue(NOW, 10);
      const second = await store.claimDue(NOW, 10);

      expect(first).toHaveLength(1);
      expect(second).toHaveLength(0);
      expect(first[0]?.nextAttemptAt).toBe(NOW + NOTICE_CLAIM_LEASE_MS);
    });

    /**
     * A sweeper that died mid-send loses nothing. This is this feature applied
     * to its own drain, and it is the case that distinguishes a lease from a
     * lock: nobody has to release it.
     */
    it('re-offers a leased notice once the lease has lapsed', async () => {
      await store.append(makeNotice());

      // Nothing released it: the appending process died mid-send. The lease
      // lapsing IS the recovery, which is this feature applied to its own drain.
      const later = await store.claimDue(NOW + NOTICE_CLAIM_LEASE_MS, 10);
      expect(later).toHaveLength(1);
      expect(later[0]?.attempts).toBe(2);
    });

    it('does not claim a notice before it is due', async () => {
      const stored = await store.append(makeNotice());
      await store.reschedule(stored.id, NOW + NOTICE_RETRY_BASE_MS, 'stream reset');

      await expect(store.claimDue(NOW, 10)).resolves.toHaveLength(0);
      await expect(store.claimDue(NOW + NOTICE_RETRY_BASE_MS, 10)).resolves.toHaveLength(1);
    });

    it('never claims a notice that was sent', async () => {
      const stored = await store.append(makeNotice());
      await store.markSent(stored.id, NOW + 5);

      await expect(store.claimDue(NOW + 10_000_000, 10)).resolves.toHaveLength(0);
      const [read] = await store.listByFleet(FLEET, 10);
      expect(read?.sentAt).toBe(NOW + 5);
    });

    // Driven from the contract's own tuple rather than a copy of it, the way
    // `run.schemas.ts` enumerates the Mongoose field: a hand-written list is one
    // that silently stops covering a reason the day one is added, which is the
    // day it most needs to.
    it.each(NOTICE_DEATH_REASONS.map((reason) => [reason] as [NoticeDeathReason]))(
      'never claims a notice buried as %s',
      async (reason) => {
        const stored = await store.append(makeNotice());
        await store.bury(stored.id, NOW + 5, reason, 'no device holds a token');

        await expect(store.claimDue(NOW + 10_000_000, 10)).resolves.toHaveLength(0);
        const [read] = await store.listByFleet(FLEET, 10);
        // Buried, not deleted: a notice that will never arrive is a fact worth
        // keeping, and `deadReason` is why the log line can say which fact.
        expect(read).toMatchObject({ deadAt: NOW + 5, deadReason: reason, sentAt: null });
      },
    );

    it('claims oldest-due first, and no more than the limit', async () => {
      const newer = await store.append(makeNotice({ runId: 'newer', createdAt: NOW + 1_000 }));
      const older = await store.append(makeNotice({ runId: 'older', createdAt: NOW }));
      await store.reschedule(newer.id, NOW + 1_000, null);
      await store.reschedule(older.id, NOW, null);

      const claimed = await store.claimDue(NOW + 5_000, 1);
      expect(claimed).toHaveLength(1);
      expect(claimed[0]?.runId).toBe('older');
    });

    /**
     * The drain sweeps every fleet — it has no caller and no credential — so
     * this is the one read here that is deliberately not fleet-scoped. Asserted
     * rather than left to the comment, because a later "tidy-up" that added a
     * fleet filter would make the drain silently blind to every fleet but one.
     */
    it('claims across fleets, because a sweeper has no fleet', async () => {
      const mine = await store.append(makeNotice());
      const theirs = await store.append(makeNotice({ fleetId: OTHER_FLEET }));
      await store.reschedule(mine.id, NOW, null);
      await store.reschedule(theirs.id, NOW, null);

      const claimed = await store.claimDue(NOW, 10);
      expect(claimed.map((n) => n.fleetId).sort()).toEqual([FLEET, OTHER_FLEET]);
    });

    // A missing id matches nothing. It must not throw: the drain applies a
    // verdict to a notice another sweeper may legitimately have finished with.
    it('is a no-op when asked to mark a notice that is not there', async () => {
      await expect(store.markSent('nope', NOW)).resolves.toBeUndefined();
      await expect(store.reschedule('nope', NOW, null)).resolves.toBeUndefined();
      await expect(store.bury('nope', NOW, 'attempts', null)).resolves.toBeUndefined();
    });
  });
}
