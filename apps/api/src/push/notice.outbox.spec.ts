import { Logger } from '@nestjs/common';
import { NOTICE_MAX_ATTEMPTS, type PushDelivery } from '@dossier/contract';
import { MemoryRunNoticeStore } from '../persistence/run.memory.stores';
import type { RunNoticeStore } from '../runs/ports';
import { DurableActivityNotifier } from './durable.activity-notifier';
import { DurableRunNotifier } from './durable.run-notifier';
import { NoticeOutbox } from './notice.outbox';
import type {
  ActivityNoticeSend,
  BudgetNoticeSend,
  RunNoticeSend,
  RunNoticeSender,
} from './ports';

/**
 * Record, then send, then mark — for all three producers.
 *
 * The cases here are the ones the merge of `DOS-run-persistence` and
 * `DOS-push-transport` made unassertable: that a notice exists before anything
 * tries to deliver it, and that a delivery which failed leaves something
 * findable behind. `DOS-delivery-observability` moved the mechanism out of
 * `DurableRunNotifier` into `NoticeOutbox` so the budget and Live Activity
 * producers get the same property, and added the cases that say each of them
 * does.
 *
 * Driven against the memory store — which is not a stand-in but the adapter the
 * free tier runs — and a sender whose result each case chooses.
 */

function delivery(overrides: Partial<PushDelivery> = {}): PushDelivery {
  return { sent: 0, dead: 0, rejected: 0, failed: 0, unconfigured: 0, unaddressable: false, ...overrides };
}

class StubSender implements RunNoticeSender {
  readonly sends: RunNoticeSend[] = [];
  readonly budgetSends: BudgetNoticeSend[] = [];
  readonly activitySends: ActivityNoticeSend[] = [];
  constructor(private readonly outcome: PushDelivery | Error = delivery({ sent: 1 })) {}

  private answer(): Promise<PushDelivery> {
    if (this.outcome instanceof Error) return Promise.reject(this.outcome);
    return Promise.resolve(this.outcome);
  }

  deliver(input: RunNoticeSend): Promise<PushDelivery> {
    this.sends.push({ ...input, deviceIds: [...input.deviceIds] });
    return this.answer();
  }

  deliverBudget(input: BudgetNoticeSend): Promise<PushDelivery> {
    this.budgetSends.push({ ...input });
    return this.answer();
  }

  deliverActivity(input: ActivityNoticeSend): Promise<PushDelivery> {
    this.activitySends.push({ ...input });
    return this.answer();
  }
}

const SEND: RunNoticeSend = {
  fleetId: 'fleet-a',
  deviceIds: ['device-iphone-1'],
  title: 'A question about your research',
  body: 'Should self-hosted deployments be in scope?',
  runId: 'run_1',
  kind: 'question',
};

const STATE = {
  runId: 'run_1',
  title: 'A run',
  machine: 'studio',
  elapsed: 12,
  startedAt: 700_000_000,
  running: 1,
  done: 0,
  retrying: 0,
  costLine: null,
  terminalNote: null,
  isLive: true,
};

/** A store whose every method works except the ones a case breaks. */
function brokenStore(overrides: Partial<RunNoticeStore>): RunNoticeStore {
  const backing = new MemoryRunNoticeStore();
  return {
    append: (n) => backing.append(n),
    claimDue: (now, limit) => backing.claimDue(now, limit),
    markSent: (id, at) => backing.markSent(id, at),
    reschedule: (id, at, err) => backing.reschedule(id, at, err),
    bury: (id, at, reason, err) => backing.bury(id, at, reason, err),
    listByFleet: (fleetId, limit) => backing.listByFleet(fleetId, limit),
    health: (input) => backing.health(input),
    purgeSettled: (before, limit) => backing.purgeSettled(before, limit),
    ...overrides,
  };
}

function runNotifier(store: RunNoticeStore, sender: RunNoticeSender): DurableRunNotifier {
  return new DurableRunNotifier(new NoticeOutbox(store, sender));
}

describe('the notice outbox', () => {
  let store: MemoryRunNoticeStore;

  beforeEach(() => {
    store = new MemoryRunNoticeStore();
  });

  it('sends the notice it was given, unchanged', async () => {
    const sender = new StubSender();
    await runNotifier(store, sender).notify(SEND);

    expect(sender.sends).toEqual([SEND]);
  });

  it('marks a notice sent when the delivery reached somebody', async () => {
    await runNotifier(store, new StubSender(delivery({ sent: 1 }))).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row?.sentAt).toEqual(expect.any(Number));
    expect(row?.deadAt).toBeNull();
  });

  /**
   * The half that went missing at the merge, and the reason the whole feature
   * exists: the record has to happen BEFORE the send, or a send that dies with
   * the process leaves nothing behind to retry.
   */
  it('records the notice before sending, so a send that throws leaves it findable', async () => {
    const sender = new StubSender(new Error('stream reset'));
    await runNotifier(store, sender).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({
      runId: 'run_1',
      kind: 'question',
      sentAt: null,
      deadAt: null,
      lastError: expect.stringContaining('stream reset') as unknown as string,
    });
    // Still scheduled — findable is only useful if something will look.
    expect(row?.nextAttemptAt).toEqual(expect.any(Number));
  });

  it('buries a notice nobody can be addressed for rather than retrying it', async () => {
    await runNotifier(store, new StubSender(delivery({ unaddressable: true }))).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'unaddressable', sentAt: null });
  });

  it('buries a notice with no transport configured', async () => {
    await runNotifier(store, new StubSender(delivery({ unconfigured: 1 }))).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'unconfigured', sentAt: null });
  });

  /**
   * A4 of `DOS-apns-resilience`, across the seam the two halves meet at.
   *
   * `DOS-notice-durability` owns how long to keep trying and `DOS-apns-resilience`
   * owns whether it is worth trying; this is the only place both are exercised at
   * once. Before the `rejected` bucket existed, a notice APNs had already refused
   * outright was rescheduled a minute out and cost five attempts across fifteen
   * minutes to reach the answer the first response carried.
   */
  it('buries a notice APNs refused on the first attempt, rather than rescheduling it', async () => {
    await runNotifier(store, new StubSender(delivery({ rejected: 1 }))).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'rejected', sentAt: null });
    expect(row?.attempts).toBe(1);
  });

  /** The brief's own example: a dead token retried with backoff. */
  it('buries a notice whose only token was dead, rather than rescheduling it', async () => {
    await runNotifier(store, new StubSender(delivery({ dead: 1 }))).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'rejected', sentAt: null });
  });

  /** One transient failure among them still buys the notice its retries. */
  it('still reschedules when one of the failures could improve with time', async () => {
    await runNotifier(store, new StubSender(delivery({ dead: 1, failed: 1 }))).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row?.deadReason).toBe(null);
    expect(row?.nextAttemptAt).toBeGreaterThan(0);
  });

  it('buries a notice that has used its last attempt', async () => {
    const outbox = new NoticeOutbox(store, new StubSender(delivery({ failed: 1 })));
    const notice = await store.append({
      channel: 'run',
      fleetId: 'fleet-a',
      runId: 'run_1',
      kind: 'done',
      title: 't',
      body: 'b',
      deviceIds: ['device-iphone-1'],
      createdAt: 1_000,
    });

    await outbox.settle({ ...notice, attempts: NOTICE_MAX_ATTEMPTS }, 2_000);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'attempts', sentAt: null });
  });

  // ── the two producers that had no outbox ───────────────────────────────────

  describe('the budget channel', () => {
    it('records a budget notice and sends it fleet-wide', async () => {
      const sender = new StubSender();
      const outbox = new NoticeOutbox(store, sender);

      await outbox.enqueue({
        channel: 'budget',
        fleetId: 'fleet-a',
        kind: 'breach',
        title: 'openai budget breached',
        body: 'Spending has passed the limit you set.',
        payload: { provider: 'openai' },
        createdAt: 1_000,
      });

      expect(sender.budgetSends).toEqual([
        {
          fleetId: 'fleet-a',
          title: 'openai budget breached',
          body: 'Spending has passed the limit you set.',
          provider: 'openai',
          kind: 'breach',
        },
      ]);
      const [row] = await store.listByFleet('fleet-a', 10);
      expect(row).toMatchObject({ channel: 'budget', runId: null, deviceIds: null });
    });

    /**
     * The gap `DOS-apns-resilience` §8.1 filed, closed: a budget breach whose
     * send failed used to be gone with the process, because the transport's
     * three attempts were all it had.
     */
    it('leaves a failed budget notice findable rather than losing it', async () => {
      const outbox = new NoticeOutbox(store, new StubSender(new Error('stream reset')));

      await outbox.enqueue({
        channel: 'budget',
        fleetId: 'fleet-a',
        kind: 'warn',
        title: 't',
        body: 'b',
        payload: { provider: 'anthropic' },
        createdAt: 1_000,
      });

      const [row] = await store.listByFleet('fleet-a', 10);
      expect(row).toMatchObject({ channel: 'budget', sentAt: null, deadAt: null });
    });

    /** The caller reads it: `unaddressable` survives only when both channels fail. */
    it('returns the inline delivery so the email leg can be merged with it', async () => {
      const outbox = new NoticeOutbox(store, new StubSender(delivery({ unaddressable: true })));

      await expect(
        outbox.enqueue({
          channel: 'budget',
          fleetId: 'fleet-a',
          kind: 'warn',
          title: 't',
          body: 'b',
          payload: { provider: 'openai' },
          createdAt: 1_000,
        }),
      ).resolves.toMatchObject({ unaddressable: true });
    });
  });

  describe('the activity channel', () => {
    it('records an activity notice and sends its whole content state', async () => {
      const sender = new StubSender();

      await new DurableActivityNotifier(new NoticeOutbox(store, sender)).update({
        fleetId: 'fleet-a',
        runId: 'run_1',
        state: STATE,
        event: 'update',
        staleAtMillis: 5_000,
      });

      expect(sender.activitySends).toEqual([
        {
          fleetId: 'fleet-a',
          runId: 'run_1',
          state: STATE,
          event: 'update',
          staleAtMillis: 5_000,
          // Never undefined on the wire: an omitted dismissal and an explicit
          // null are the same thing to APNs, and the row has to store one of them.
          dismissAtMillis: null,
        },
      ]);
    });

    /**
     * Durability alone would have made this worse, so the outbox supersedes.
     *
     * A Live Activity payload is a snapshot: replaying a four-minute-old one
     * paints stale progress, and if the run has finished it paints a live frame
     * over an ended one. The newest state wins, and an `end` replaces the
     * `update` it superseded — the same judgement `apnsCollapseId(runId)` makes
     * on the wire.
     */
    it('keeps only the newest unsent update for a run', async () => {
      const notifier = new DurableActivityNotifier(
        new NoticeOutbox(store, new StubSender(new Error('stream reset'))),
      );

      await notifier.update({ fleetId: 'fleet-a', runId: 'run_1', state: STATE, event: 'update' });
      await notifier.update({
        fleetId: 'fleet-a',
        runId: 'run_1',
        state: { ...STATE, isLive: false, done: 3 },
        event: 'end',
      });

      const rows = await store.listByFleet('fleet-a', 10);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.channel === 'activity' && rows[0].payload.event).toBe('end');
    });

    /**
     * A stored state this build cannot send is a request that will not build in
     * a minute either, so it is a permanent rejection rather than four more
     * attempts across fifteen minutes. The row is `Mixed` in Mongo, so a state
     * written by an older build is a real possibility rather than a hypothetical.
     */
    it('buries an activity notice whose stored state cannot be sent', async () => {
      const sender = new StubSender();
      const outbox = new NoticeOutbox(store, sender);

      await outbox.enqueue({
        channel: 'activity',
        fleetId: 'fleet-a',
        runId: 'run_1',
        kind: 'update',
        payload: {
          state: { runId: 'run_1' } as unknown as typeof STATE,
          event: 'update',
          staleAtMillis: null,
          dismissAtMillis: null,
        },
        createdAt: 1_000,
      });

      expect(sender.activitySends).toHaveLength(0);
      const [row] = await store.listByFleet('fleet-a', 10);
      expect(row).toMatchObject({ deadReason: 'rejected', sentAt: null });
    });
  });

  // ── the log a human is meant to read ───────────────────────────────────────

  describe('says how much a burial matters', () => {
    /**
     * Every burial used to log at `warn`, including the revoke case — which is
     * the most common one there is and is nothing going wrong. A warn stream
     * whose routine case is its loudest case is a stream nobody reads, which is
     * exactly why "recorded" never became "told".
     */
    it('logs an expected burial below warn', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();

      await runNotifier(store, new StubSender(delivery({ unaddressable: true }))).notify(SEND);

      expect(warn).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('unaddressable'));
      warn.mockRestore();
      log.mockRestore();
    });

    it('logs an actionable burial at warn', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      await runNotifier(store, new StubSender(delivery({ unconfigured: 1 }))).notify(SEND);

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('unconfigured'));
      warn.mockRestore();
    });
  });

  // A8 of `DOS-notice-durability`, and the promise `runs/ports.ts` makes: a run
  // must never fail because a notice did. Every failure mode is swallowed.
  describe('cannot fail its caller', () => {
    it('when the transport throws', async () => {
      await expect(
        runNotifier(store, new StubSender(new Error('stream reset'))).notify(SEND),
      ).resolves.toBeUndefined();
    });

    it('when the outbox cannot be written', async () => {
      const broken = brokenStore({ append: () => Promise.reject(new Error('mongo is down')) });
      const sender = new StubSender();

      await expect(runNotifier(broken, sender).notify(SEND)).resolves.toBeUndefined();
      // Best-effort rather than silent: an unrecordable notice is still worth
      // sending, and that is what the merged behaviour was for every notice.
      expect(sender.sends).toHaveLength(1);
    });

    /**
     * The inline fallback has to work for every channel, not only the one it was
     * written for — it is the path with no row, so it is the one path a stored
     * notice's shape cannot carry.
     */
    it('when the outbox cannot be written, for a budget notice too', async () => {
      const broken = brokenStore({ append: () => Promise.reject(new Error('mongo is down')) });
      const sender = new StubSender();

      await new NoticeOutbox(broken, sender).enqueue({
        channel: 'budget',
        fleetId: 'fleet-a',
        kind: 'breach',
        title: 't',
        body: 'b',
        payload: { provider: 'openai' },
        createdAt: 1_000,
      });

      expect(sender.budgetSends).toHaveLength(1);
      expect(sender.budgetSends[0]?.provider).toBe('openai');
    });

    it('when the outbox cannot be written, for an activity too', async () => {
      const broken = brokenStore({ append: () => Promise.reject(new Error('mongo is down')) });
      const sender = new StubSender();

      await new DurableActivityNotifier(new NoticeOutbox(broken, sender)).update({
        fleetId: 'fleet-a',
        runId: 'run_1',
        state: STATE,
        event: 'end',
      });

      expect(sender.activitySends).toHaveLength(1);
      expect(sender.activitySends[0]?.event).toBe('end');
    });

    it('when the outbox cannot be written AND the transport throws', async () => {
      const broken = brokenStore({ append: () => Promise.reject(new Error('mongo is down')) });

      await expect(
        runNotifier(broken, new StubSender(new Error('stream reset'))).notify(SEND),
      ).resolves.toBeUndefined();
    });

    it('when the verdict cannot be written back', async () => {
      const backing = new MemoryRunNoticeStore();
      const unmarkable: RunNoticeStore = {
        append: (n) => backing.append(n),
        claimDue: (now, limit) => backing.claimDue(now, limit),
        reschedule: (id, at, err) => backing.reschedule(id, at, err),
        bury: (id, at, reason, err) => backing.bury(id, at, reason, err),
        listByFleet: (fleetId, limit) => backing.listByFleet(fleetId, limit),
        health: (input) => backing.health(input),
        purgeSettled: (before, limit) => backing.purgeSettled(before, limit),
        markSent: () => Promise.reject(new Error('mongo went away mid-settle')),
      };

      await expect(runNotifier(unmarkable, new StubSender()).notify(SEND)).resolves.toBeUndefined();

      // Unmarked, therefore still claimed — the lease lapses and it is tried
      // again. At worst a duplicate banner, never a lost one.
      const [row] = await backing.listByFleet('fleet-a', 10);
      expect(row?.sentAt).toBeNull();
    });
  });
});
