import {
  MAX_NOTICE_ERROR_CHARS,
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

/**
 * The three producers' inputs, named so a case can say which one it means.
 *
 * `NewRunNotice` is a discriminated union since
 * `DOS-delivery-observability`, and `Partial<union>` distributes into something
 * no builder can satisfy — so each builder is typed to its own arm. That is also
 * what makes an over-written override a compile error rather than a row with a
 * `provider` on the run channel.
 */
type NewRunAlert = Extract<NewRunNotice, { channel: 'run' }>;
type NewBudgetAlert = Extract<NewRunNotice, { channel: 'budget' }>;
type NewActivityNotice = Extract<NewRunNotice, { channel: 'activity' }>;

export function makeNotice(overrides: Partial<NewRunAlert> = {}): NewRunAlert {
  return {
    channel: 'run',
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

export function makeBudgetNotice(overrides: Partial<NewBudgetAlert> = {}): NewBudgetAlert {
  return {
    channel: 'budget',
    fleetId: FLEET,
    kind: 'breach',
    title: 'openai budget breached',
    body: 'Spending on openai has passed the limit you set.',
    payload: { provider: 'openai' },
    createdAt: NOW,
    ...overrides,
  };
}

export function makeActivityNotice(overrides: Partial<NewActivityNotice> = {}): NewActivityNotice {
  return {
    channel: 'activity',
    fleetId: FLEET,
    runId: 'run_1',
    kind: 'update',
    payload: {
      state: {
        runId: 'run_1',
        title: 'A run',
        machine: 'studio',
        elapsed: 42,
        startedAt: 700_000_000,
        running: 1,
        done: 2,
        retrying: 0,
        costLine: null,
        terminalNote: null,
        isLive: true,
      },
      event: 'update',
      staleAtMillis: NOW + 60_000,
      dismissAtMillis: null,
    },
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
    // ── three channels, one outbox (DOS-delivery-observability) ─────────────

    /**
     * A budget notice is fleet-wide, and the row has to be able to SAY that.
     *
     * `PushService.alertDevices` documents the rule this protects: omitting the
     * device list addresses the whole fleet, `[]` addresses nobody, "and the two
     * must never collapse into each other". A store that helpfully defaulted a
     * missing list to `[]` would turn every budget breach into a notice sent to
     * no one — silently, and on the path where somebody is spending money.
     */
    it('stores a budget notice with no run and no device list', async () => {
      const stored = await store.append(makeBudgetNotice());

      expect(stored.channel).toBe('budget');
      expect(stored.runId).toBeNull();
      expect(stored.deviceIds).toBeNull();
      expect(stored.payload).toEqual({ provider: 'openai' });
    });

    it('stores an activity notice with its whole content state', async () => {
      const stored = await store.append(makeActivityNotice());

      expect(stored.channel).toBe('activity');
      expect(stored.deviceIds).toBeNull();
      expect(stored.payload).toEqual(makeActivityNotice().payload);
    });

    it('claims all three channels through one drain query', async () => {
      const run = await store.append(makeNotice());
      const budget = await store.append(makeBudgetNotice());
      const activity = await store.append(makeActivityNotice());
      for (const id of [run.id, budget.id, activity.id]) await store.reschedule(id, NOW, null);

      const claimed = await store.claimDue(NOW, 10);
      expect(claimed.map((n) => n.channel).sort()).toEqual(['activity', 'budget', 'run']);
    });

    /**
     * An Activity supersedes; an alert stacks.
     *
     * The payload is a SNAPSHOT, so a queue of stale ones is durability making
     * the product worse — a retry four minutes late paints old progress over a
     * run that has since finished. The key is the one `apnsCollapseId(runId)`
     * already collapses on, so the outbox and the wire agree about what is
     * redundant.
     */
    it('supersedes an unsent activity notice for the same run', async () => {
      await store.append(makeActivityNotice());
      const second = await store.append(
        makeActivityNotice({
          payload: {
            ...makeActivityNotice().payload,
            state: { ...makeActivityNotice().payload.state, done: 9 },
            event: 'end',
          },
        }),
      );

      const pending = await store.listByFleet(FLEET, 10);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.id).toBe(second.id);
      expect(pending[0]?.channel === 'activity' && pending[0].payload.event).toBe('end');
    });

    it('supersedes nothing that is sent, buried, or another run', async () => {
      const sent = await store.append(makeActivityNotice({ runId: 'run_sent' }));
      await store.markSent(sent.id, NOW);
      const buried = await store.append(makeActivityNotice({ runId: 'run_dead' }));
      await store.bury(buried.id, NOW, 'attempts', null);
      const otherRun = await store.append(makeActivityNotice({ runId: 'run_other' }));
      const otherFleet = await store.append(makeActivityNotice({ fleetId: OTHER_FLEET }));

      await store.append(makeActivityNotice());

      const mine = await store.listByFleet(FLEET, 10);
      expect(mine.map((n) => n.id)).toContain(sent.id);
      expect(mine.map((n) => n.id)).toContain(buried.id);
      expect(mine.map((n) => n.id)).toContain(otherRun.id);
      expect((await store.listByFleet(OTHER_FLEET, 10)).map((n) => n.id)).toContain(
        otherFleet.id,
      );
    });

    // An alert is an EVENT. Two of them are two things that happened, and the
    // supersede must not have quietly generalised to every channel.
    it('stacks two run notices for one run rather than superseding', async () => {
      await store.append(makeNotice());
      await store.append(makeNotice());
      expect(await store.listByFleet(FLEET, 10)).toHaveLength(2);
    });

    // ── the operator view ──────────────────────────────────────────────────

    it('reports the outbox depth, and how much of it the drain has not reached', async () => {
      const due = await store.append(makeNotice({ runId: 'due' }));
      await store.reschedule(due.id, NOW - 1_000, null);
      await store.append(makeNotice({ runId: 'leased' }));
      const delivered = await store.append(makeNotice({ runId: 'sent' }));
      await store.markSent(delivered.id, NOW);

      const health = await store.health({ sinceMillis: NOW - 1_000, nowMillis: NOW, limit: 10 });

      expect(health.pending).toBe(2);
      // Only the one whose next attempt has passed. The leased row is a notice
      // in flight, not a backlog.
      expect(health.overdue).toBe(1);
      expect(health.sent).toBe(1);
      expect(health.readAt).toBe(NOW);
    });

    it('groups burials by channel and reason, in the order the contract declares', async () => {
      const first = await store.append(makeNotice({ runId: 'a' }));
      const second = await store.append(makeNotice({ runId: 'b' }));
      const budget = await store.append(makeBudgetNotice());
      await store.bury(first.id, NOW, 'rejected', 'BadCollapseId');
      await store.bury(second.id, NOW, 'rejected', 'BadCollapseId');
      await store.bury(budget.id, NOW, 'unaddressable', null);

      const health = await store.health({ sinceMillis: NOW - 1_000, nowMillis: NOW, limit: 10 });

      expect(health.dead).toEqual([
        { channel: 'run', reason: 'rejected', count: 2 },
        { channel: 'budget', reason: 'unaddressable', count: 1 },
      ]);
    });

    it('leaves a burial older than the window out of the counts', async () => {
      const old = await store.append(makeNotice());
      await store.bury(old.id, NOW - 10_000, 'attempts', null);

      const health = await store.health({ sinceMillis: NOW - 1_000, nowMillis: NOW, limit: 10 });
      expect(health.dead).toEqual([]);
      expect(health.recent).toEqual([]);
    });

    /**
     * The sample is the ACTIONABLE tail only.
     *
     * `unaddressable` is the revoke rule working — a phone signed out — and it is
     * the most common burial there is. Letting it into a bounded sample would
     * spend the whole limit on the one reason nobody is going to chase, which is
     * how "recorded" fails to become "told" a second time.
     */
    it('samples only the actionable burials, newest first', async () => {
      const expected = await store.append(makeNotice({ runId: 'revoked' }));
      await store.bury(expected.id, NOW, 'unaddressable', null);
      const older = await store.append(makeNotice({ runId: 'older' }));
      await store.bury(older.id, NOW - 500, 'attempts', 'ECONNRESET');
      const newer = await store.append(makeBudgetNotice());
      await store.bury(newer.id, NOW - 100, 'unconfigured', null);

      const health = await store.health({ sinceMillis: NOW - 1_000, nowMillis: NOW, limit: 10 });

      expect(health.recent.map((n) => n.reason)).toEqual(['unconfigured', 'attempts']);
      expect(health.recent[0]).toMatchObject({ channel: 'budget', kind: 'breach', attempts: 1 });
      expect(health.recent[1]?.lastError).toBe('ECONNRESET');
    });

    it('honours the sample limit', async () => {
      for (const runId of ['a', 'b', 'c']) {
        const row = await store.append(makeNotice({ runId }));
        await store.bury(row.id, NOW, 'rejected', null);
      }
      const health = await store.health({ sinceMillis: NOW - 1_000, nowMillis: NOW, limit: 2 });
      expect(health.recent).toHaveLength(2);
      // The grouped counts are NOT limited — a limit on the sample must not
      // become a limit on the arithmetic.
      expect(health.dead).toEqual([{ channel: 'run', reason: 'rejected', count: 3 }]);
    });

    /**
     * The view is read by an operator console, and it carries nothing that
     * identifies a tenant (spec §6, A12). Asserted by serialising the whole
     * response and looking for the distinctive ids that went in — a field added
     * later fails here rather than shipping quietly.
     */
    it('reports no fleet id, run id or address anywhere in the view', async () => {
      const row = await store.append(
        makeNotice({ fleetId: 'fleet-distinctive', runId: 'run-distinctive' }),
      );
      await store.bury(row.id, NOW, 'rejected', 'no token here');

      const serialised = JSON.stringify(
        await store.health({ sinceMillis: NOW - 1_000, nowMillis: NOW, limit: 10 }),
      );

      expect(serialised).not.toContain('fleet-distinctive');
      expect(serialised).not.toContain('run-distinctive');
      expect(serialised).not.toContain('device-mac-1');
    });

    it('caps a very long transport error rather than passing it through', async () => {
      const row = await store.append(makeNotice());
      await store.bury(row.id, NOW, 'attempts', 'x'.repeat(5_000));

      const health = await store.health({ sinceMillis: NOW - 1_000, nowMillis: NOW, limit: 10 });
      expect(health.recent[0]?.lastError?.length).toBeLessThanOrEqual(
        MAX_NOTICE_ERROR_CHARS + 1,
      );
    });

    it('answers an empty outbox with zeroes rather than with nothing', async () => {
      const health = await store.health({ sinceMillis: NOW - 1_000, nowMillis: NOW, limit: 10 });
      expect(health).toMatchObject({ pending: 0, overdue: 0, sent: 0, dead: [], recent: [] });
      expect(health.windowMillis).toBe(1_000);
    });

    describe('retention', () => {
      // `DOS-retention-sweepers`. Every case here is about what the purge CANNOT
      // touch as much as what it can: a retention sweep that can reach an owed
      // notice is a mechanism that loses deliveries to save disk.

      it('deletes a sent notice that settled before the cutoff', async () => {
        const row = await store.append(makeNotice());
        await store.markSent(row.id, NOW - 10_000);

        expect(await store.purgeSettled(NOW - 5_000, 50)).toBe(1);
        expect(await store.listByFleet(FLEET, 10)).toHaveLength(0);
      });

      it('deletes a buried notice that settled before the cutoff', async () => {
        const row = await store.append(makeNotice());
        await store.bury(row.id, NOW - 10_000, 'attempts', 'gave up');

        expect(await store.purgeSettled(NOW - 5_000, 50)).toBe(1);
        expect(await store.listByFleet(FLEET, 10)).toHaveLength(0);
      });

      it('never deletes an UNSENT notice, however old it is', async () => {
        // The property that makes a retention sweep unable to lose a delivery.
        // Appended a year before the cutoff and still owed, so still here.
        await store.append(makeNotice({ createdAt: NOW - 365 * 24 * 60 * 60 * 1000 }));

        expect(await store.purgeSettled(NOW, 50)).toBe(0);
        expect(await store.listByFleet(FLEET, 10)).toHaveLength(1);
      });

      it('never deletes a notice mid-retry, however old it is', async () => {
        const row = await store.append(makeNotice({ createdAt: NOW - 365 * 24 * 60 * 60 * 1000 }));
        await store.reschedule(row.id, NOW - 300_000, 'APNs was unreachable');

        expect(await store.purgeSettled(NOW, 50)).toBe(0);
        expect(await store.listByFleet(FLEET, 10)).toHaveLength(1);
      });

      it('dates a row by when it SETTLED, not by when it was created', async () => {
        // Created long ago, delivered a moment ago. That is a delivery from a
        // moment ago, and the operator view's window is about when things
        // finished — so a cutoff between the two must not reach it.
        const row = await store.append(makeNotice({ createdAt: NOW - 90 * 24 * 60 * 60 * 1000 }));
        await store.markSent(row.id, NOW - 1_000);

        expect(await store.purgeSettled(NOW - 60 * 60 * 1000, 50)).toBe(0);
        expect(await store.listByFleet(FLEET, 10)).toHaveLength(1);

        expect(await store.purgeSettled(NOW, 50)).toBe(1);
      });

      it('leaves a notice that settled after the cutoff', async () => {
        const row = await store.append(makeNotice());
        await store.markSent(row.id, NOW);

        expect(await store.purgeSettled(NOW - 1, 50)).toBe(0);
        expect(await store.listByFleet(FLEET, 10)).toHaveLength(1);
      });

      it('honours the batch bound and leaves the rest for the next sweep', async () => {
        for (let i = 0; i < 5; i += 1) {
          const row = await store.append(makeNotice({ createdAt: NOW - 10_000 + i }));
          await store.markSent(row.id, NOW - 9_000);
        }

        expect(await store.purgeSettled(NOW, 2)).toBe(2);
        expect(await store.listByFleet(FLEET, 10)).toHaveLength(3);
        expect(await store.purgeSettled(NOW, 50)).toBe(3);
        expect(await store.listByFleet(FLEET, 10)).toHaveLength(0);
      });

      it('purges across every channel and every fleet, because retention is not tenant-scoped', async () => {
        const run = await store.append(makeNotice());
        const budget = await store.append(makeBudgetNotice({ fleetId: OTHER_FLEET }));
        const activity = await store.append(makeActivityNotice());
        await store.markSent(run.id, NOW - 10_000);
        await store.markSent(budget.id, NOW - 10_000);
        await store.bury(activity.id, NOW - 10_000, 'rejected', null);

        expect(await store.purgeSettled(NOW, 50)).toBe(3);
      });

      it('answers an empty outbox with zero rather than throwing', async () => {
        expect(await store.purgeSettled(NOW, 50)).toBe(0);
      });

      it('leaves the operator view unchanged when it sweeps only what the view cannot see', async () => {
        // The brief's constraint, asserted end to end: a purge whose cutoff is
        // older than the view's window is invisible to the view.
        const inWindow = await store.append(makeNotice());
        await store.markSent(inWindow.id, NOW - 60_000);
        const older = await store.append(makeNotice({ createdAt: NOW - 100 * 60 * 60 * 1000 }));
        await store.bury(older.id, NOW - 99 * 60 * 60 * 1000, 'attempts', 'gave up');

        const query = { sinceMillis: NOW - 24 * 60 * 60 * 1000, nowMillis: NOW, limit: 10 };
        const before = await store.health(query);
        expect(await store.purgeSettled(NOW - 24 * 60 * 60 * 1000, 50)).toBe(1);
        expect(await store.health(query)).toEqual(before);
      });
    });
  });
}
