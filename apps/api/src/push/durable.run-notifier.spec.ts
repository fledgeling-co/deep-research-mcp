import { NOTICE_MAX_ATTEMPTS, type PushDelivery } from '@dossier/contract';
import { MemoryRunNoticeStore } from '../persistence/run.memory.stores';
import type { RunNoticeStore } from '../runs/ports';
import { DurableRunNotifier } from './durable.run-notifier';
import type { RunNoticeSend, RunNoticeSender } from './ports';

/**
 * Record, then send, then mark.
 *
 * The cases here are the ones the merge of `DOS-run-persistence` and
 * `DOS-push-transport` made unassertable: that a notice exists before anything
 * tries to deliver it, and that a delivery which failed leaves something
 * findable behind. Driven against the memory store — which is not a stand-in but
 * the adapter the free tier runs — and a sender whose result each case chooses.
 */

function delivery(overrides: Partial<PushDelivery> = {}): PushDelivery {
  return { sent: 0, dead: 0, rejected: 0, failed: 0, unconfigured: 0, unaddressable: false, ...overrides };
}

class StubSender implements RunNoticeSender {
  readonly sends: RunNoticeSend[] = [];
  constructor(private readonly outcome: PushDelivery | Error = delivery({ sent: 1 })) {}

  deliver(input: RunNoticeSend): Promise<PushDelivery> {
    this.sends.push({ ...input, deviceIds: [...input.deviceIds] });
    if (this.outcome instanceof Error) return Promise.reject(this.outcome);
    return Promise.resolve(this.outcome);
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

describe('the durable run notifier', () => {
  let store: MemoryRunNoticeStore;

  beforeEach(() => {
    store = new MemoryRunNoticeStore();
  });

  it('sends the notice it was given, unchanged', async () => {
    const sender = new StubSender();
    await new DurableRunNotifier(store, sender).notify(SEND);

    expect(sender.sends).toEqual([SEND]);
  });

  it('marks a notice sent when the delivery reached somebody', async () => {
    await new DurableRunNotifier(store, new StubSender(delivery({ sent: 1 }))).notify(SEND);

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
    await new DurableRunNotifier(store, sender).notify(SEND);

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
    await new DurableRunNotifier(store, new StubSender(delivery({ unaddressable: true }))).notify(
      SEND,
    );

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'unaddressable', sentAt: null });
  });

  it('buries a notice with no transport configured', async () => {
    await new DurableRunNotifier(store, new StubSender(delivery({ unconfigured: 1 }))).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'unconfigured', sentAt: null });
  });

  /**
   * A4, across the seam the two halves meet at.
   *
   * `DOS-notice-durability` owns how long to keep trying and `DOS-apns-resilience`
   * owns whether it is worth trying; this is the only place both are exercised at
   * once. Before the `rejected` bucket existed, a notice APNs had already refused
   * outright was rescheduled a minute out and cost five attempts across fifteen
   * minutes to reach the answer the first response carried.
   */
  it('buries a notice APNs refused on the first attempt, rather than rescheduling it', async () => {
    await new DurableRunNotifier(store, new StubSender(delivery({ rejected: 1 }))).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'rejected', sentAt: null });
    expect(row?.attempts).toBe(1);
  });

  /** The brief's own example: a dead token retried with backoff. */
  it('buries a notice whose only token was dead, rather than rescheduling it', async () => {
    await new DurableRunNotifier(store, new StubSender(delivery({ dead: 1 }))).notify(SEND);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'rejected', sentAt: null });
  });

  /** A5: one transient failure among them still buys the notice its retries. */
  it('still reschedules when one of the failures could improve with time', async () => {
    await new DurableRunNotifier(store, new StubSender(delivery({ dead: 1, failed: 1 }))).notify(
      SEND,
    );

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row?.deadReason).toBe(null);
    expect(row?.nextAttemptAt).toBeGreaterThan(0);
  });

  it('buries a notice that has used its last attempt', async () => {
    const notifier = new DurableRunNotifier(store, new StubSender(delivery({ failed: 1 })));
    const notice = await store.append({
      fleetId: 'fleet-a',
      runId: 'run_1',
      kind: 'done',
      title: 't',
      body: 'b',
      deviceIds: ['device-iphone-1'],
      createdAt: 1_000,
    });

    await notifier.settle({ ...notice, attempts: NOTICE_MAX_ATTEMPTS }, 2_000);

    const [row] = await store.listByFleet('fleet-a', 10);
    expect(row).toMatchObject({ deadReason: 'attempts', sentAt: null });
  });

  // A8 of the spec, and the promise `runs/ports.ts` makes: a run must never fail
  // because a notice did. Every failure mode of this class is swallowed.
  describe('cannot fail a run', () => {
    it('when the transport throws', async () => {
      await expect(
        new DurableRunNotifier(store, new StubSender(new Error('stream reset'))).notify(SEND),
      ).resolves.toBeUndefined();
    });

    it('when the outbox cannot be written', async () => {
      const broken: RunNoticeStore = {
        append: () => Promise.reject(new Error('mongo is down')),
        claimDue: () => Promise.resolve([]),
        markSent: () => Promise.resolve(),
        reschedule: () => Promise.resolve(),
        bury: () => Promise.resolve(),
        listByFleet: () => Promise.resolve([]),
      };
      const sender = new StubSender();

      await expect(new DurableRunNotifier(broken, sender).notify(SEND)).resolves.toBeUndefined();
      // Best-effort rather than silent: an unrecordable notice is still worth
      // sending, and that is what the merged behaviour was for every notice.
      expect(sender.sends).toHaveLength(1);
    });

    it('when the outbox cannot be written AND the transport throws', async () => {
      const broken: RunNoticeStore = {
        append: () => Promise.reject(new Error('mongo is down')),
        claimDue: () => Promise.resolve([]),
        markSent: () => Promise.resolve(),
        reschedule: () => Promise.resolve(),
        bury: () => Promise.resolve(),
        listByFleet: () => Promise.resolve([]),
      };

      await expect(
        new DurableRunNotifier(broken, new StubSender(new Error('stream reset'))).notify(SEND),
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
        markSent: () => Promise.reject(new Error('mongo went away mid-settle')),
      };

      await expect(
        new DurableRunNotifier(unmarkable, new StubSender()).notify(SEND),
      ).resolves.toBeUndefined();

      // Unmarked, therefore still claimed — the lease lapses and it is tried
      // again. At worst a duplicate banner, never a lost one.
      const [row] = await backing.listByFleet('fleet-a', 10);
      expect(row?.sentAt).toBeNull();
    });
  });
});
