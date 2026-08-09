import { NOTICE_CLAIM_LEASE_MS, NOTICE_MAX_ATTEMPTS } from '@dossier/contract';
import { MemoryDeviceStore } from '../persistence/memory.stores';
import { MemoryRunNoticeStore } from '../persistence/run.memory.stores';
import type { DeviceStore } from '../pairing/ports';
import { ApnsClient } from './apns.client';
import { ApnsRunNotifier } from './apns.run-notifier';
import { DurableActivityNotifier } from './durable.activity-notifier';
import { DurableRunNotifier } from './durable.run-notifier';
import { NoticeDrain } from './notice.drain';
import { NoticeOutbox } from './notice.outbox';
import { PushService } from './push.service';

/**
 * The drain, and the property the whole feature exists for.
 *
 * `DOS-run-persistence` recorded a notice durably so a drain could find one that
 * was owed after a restart, and wrote down that the drain was somebody else's;
 * `DOS-push-transport` built the wire and did not record. Neither half is a
 * feature on its own, and the case below is the one that proves they are joined:
 * a notice whose delivery failed, the notifier that failed it **discarded
 * entirely**, and a new one built on the same store delivering it.
 *
 * ## The transport is real here, and its stub is the network
 *
 * `PushService` and `ApnsRunNotifier` are the production classes, driven against
 * a fake `ApnsClient`. Testing the drain against a stub notifier would prove the
 * loop and nothing about the thing it loops over — in particular it would not
 * prove A5, where the reason a notice dies is that the device registry no longer
 * holds a token, which is a fact only the real fan-out can discover.
 */

const FLEET = 'fleet-a';
const DEVICE = 'device-iphone-1';
const TOKEN = 'a'.repeat(64);
const NOW = 1_700_000_000_000;

/** APNs, as a switch a case can set. */
class FakeApns {
  configured = true;
  outcome: 'sent' | 'failed' | 'dead' = 'sent';
  sends = 0;

  send(): Promise<{ outcome: 'sent' | 'failed' | 'dead'; reason?: string }> {
    this.sends += 1;
    return Promise.resolve({ outcome: this.outcome, reason: 'ServiceUnavailable' });
  }
}

type Rig = {
  apns: FakeApns;
  devices: DeviceStore;
  notices: MemoryRunNoticeStore;
  notifier: DurableRunNotifier;
  activity: DurableActivityNotifier;
  outbox: NoticeOutbox;
  drain: NoticeDrain;
};

/**
 * A whole push stack over a given outbox and device registry.
 *
 * Built as a factory rather than in `beforeEach` because the restart case needs
 * TWO of them over ONE store — which is the only honest way to say "the process
 * that owed this notice is gone".
 */
function rig(notices: MemoryRunNoticeStore, devices: DeviceStore, apns: FakeApns): Rig {
  const push = new PushService(apns as unknown as ApnsClient, devices);
  const sender = new ApnsRunNotifier(push);
  // ONE outbox behind all three producers — the shape the brief asked for, and
  // the reason a single drain covers every channel below.
  const outbox = new NoticeOutbox(notices, sender);
  return {
    apns,
    devices,
    notices,
    outbox,
    notifier: new DurableRunNotifier(outbox),
    activity: new DurableActivityNotifier(outbox),
    drain: new NoticeDrain(notices, outbox),
  };
}

async function pairedDevice(
  fleets: readonly { fleetId: string; deviceId: string; token: string }[] = [
    { fleetId: FLEET, deviceId: DEVICE, token: TOKEN },
  ],
): Promise<DeviceStore> {
  const devices = new MemoryDeviceStore();
  for (const { fleetId, deviceId, token } of fleets) {
    await devices.insert({
      id: deviceId,
      fleetId,
      kind: 'ios',
      name: 'iPhone (Luke)',
      credentialHmac: `hmac-${deviceId}`,
      pairedAt: NOW,
      lastSeenAt: NOW,
      keyCount: 0,
      signedInRunners: 0,
      runningCount: 0,
    });
    await devices.registerPushToken(fleetId, deviceId, {
      kind: 'alert',
      token,
      runId: null,
      environment: 'sandbox',
      registeredAt: NOW,
    });
  }
  return devices;
}

/** A fleet whose phone also holds a Live Activity token for `run_1`. */
async function activityDevice(): Promise<DeviceStore> {
  const devices = await pairedDevice();
  await devices.registerPushToken(FLEET, DEVICE, {
    kind: 'liveActivityUpdate',
    token: 'd'.repeat(64),
    runId: 'run_1',
    environment: 'sandbox',
    registeredAt: NOW,
  });
  return devices;
}

const NOTICE = {
  fleetId: FLEET,
  deviceIds: [DEVICE],
  title: 'Your report is ready',
  body: 'Vector database memory claims',
  runId: 'run_1',
  kind: 'done',
};

describe('the notice drain', () => {
  it('does nothing, cheaply, when the outbox is empty', async () => {
    const { drain } = rig(new MemoryRunNoticeStore(), await pairedDevice(), new FakeApns());

    await expect(drain.drainOnce(NOW)).resolves.toBe(0);
  });

  /**
   * A4, and the sentence the brief is written around: *"a delivery that fails
   * while the process dies is simply gone."*
   *
   * The first stack fails the send and is then thrown away — no reference to it
   * survives into the second half of the case, which is as close as a single
   * process gets to a restart. The second stack shares only the outbox, exactly
   * as a restarted API shares only its database.
   */
  it('delivers a notice a discarded process failed to send', async () => {
    const notices = new MemoryRunNoticeStore();
    const devices = await pairedDevice();

    const failing = new FakeApns();
    failing.outcome = 'failed';
    await rig(notices, devices, failing).notifier.notify(NOTICE);

    const [owed] = await notices.listByFleet(FLEET, 10);
    expect(owed).toMatchObject({ sentAt: null, deadAt: null });

    // A new stack, on the same outbox. Nothing of the first survives.
    const restarted = rig(notices, devices, new FakeApns());
    const due = owed?.nextAttemptAt ?? NOW;

    await expect(restarted.drain.drainOnce(due)).resolves.toBe(1);
    const [delivered] = await notices.listByFleet(FLEET, 10);
    expect(delivered?.sentAt).toBe(due);
    expect(restarted.apns.sends).toBe(1);
  });

  it('does not send a notice twice once it has landed', async () => {
    const notices = new MemoryRunNoticeStore();
    const stack = rig(notices, await pairedDevice(), new FakeApns());

    await stack.notifier.notify(NOTICE);
    expect(stack.apns.sends).toBe(1);

    // Long past every lease and every backoff. A sent notice is out of the
    // claim's filter for good.
    await expect(stack.drain.drainOnce(NOW + 10 * NOTICE_CLAIM_LEASE_MS)).resolves.toBe(0);
    expect(stack.apns.sends).toBe(1);
  });

  /**
   * A5, and the brief's own requirement: *"`DELETE /v1/devices/me/push-token`'s
   * existing revoke bookkeeping is respected — a notice owed to a device that
   * has since revoked its token is dead, not retried."*
   *
   * The revocation happens BETWEEN the record and the retry, which is the window
   * that only exists because notices are now durable. Nothing about waiting
   * brings that token back, so waiting is the wrong answer.
   */
  it('buries a notice owed to a device that has since revoked its token', async () => {
    const notices = new MemoryRunNoticeStore();
    const devices = await pairedDevice();

    const failing = new FakeApns();
    failing.outcome = 'failed';
    const stack = rig(notices, devices, failing);
    await stack.notifier.notify(NOTICE);

    await devices.revokePushToken(FLEET, DEVICE, TOKEN);

    const [owed] = await notices.listByFleet(FLEET, 10);
    await stack.drain.drainOnce(owed?.nextAttemptAt ?? NOW);

    const [buried] = await notices.listByFleet(FLEET, 10);
    expect(buried).toMatchObject({ deadReason: 'unaddressable', sentAt: null });
    // And it stays buried: the next sweep claims nothing at all.
    await expect(stack.drain.drainOnce(NOW + 10 * NOTICE_CLAIM_LEASE_MS)).resolves.toBe(0);
  });

  /**
   * A6. A notice retried for ever is a different bug, so the bound is exercised
   * to its end rather than asserted from the policy — the policy is already
   * proved in the contract suite, and what this proves is that the drain
   * actually reaches it.
   */
  it('stops retrying a notice that has used its attempts', async () => {
    const notices = new MemoryRunNoticeStore();
    const failing = new FakeApns();
    failing.outcome = 'failed';
    const stack = rig(notices, await pairedDevice(), failing);

    await stack.notifier.notify(NOTICE);

    // Sweep at each successive due time until the policy buries it.
    let sweeps = 0;
    for (let i = 0; i < NOTICE_MAX_ATTEMPTS + 3; i += 1) {
      const [row] = await notices.listByFleet(FLEET, 10);
      if (row === undefined || row.deadAt !== null) break;
      sweeps += await stack.drain.drainOnce(row.nextAttemptAt);
    }

    const [dead] = await notices.listByFleet(FLEET, 10);
    expect(dead).toMatchObject({ deadReason: 'attempts', sentAt: null });
    expect(dead?.attempts).toBe(NOTICE_MAX_ATTEMPTS);
    // Four drained retries after the inline attempt — the bound, not a coincidence.
    expect(sweeps).toBe(NOTICE_MAX_ATTEMPTS - 1);
    expect(failing.sends).toBe(NOTICE_MAX_ATTEMPTS);

    await expect(stack.drain.drainOnce(NOW + 10 * NOTICE_CLAIM_LEASE_MS)).resolves.toBe(0);
  });

  it('drains every fleet in one sweep, because a sweeper has no fleet', async () => {
    const notices = new MemoryRunNoticeStore();
    const devices = await pairedDevice([
      { fleetId: FLEET, deviceId: DEVICE, token: TOKEN },
      { fleetId: 'fleet-b', deviceId: 'device-iphone-2', token: 'b'.repeat(64) },
    ]);
    const failing = new FakeApns();
    failing.outcome = 'failed';
    const stack = rig(notices, devices, failing);

    await stack.notifier.notify(NOTICE);
    await stack.notifier.notify({
      ...NOTICE,
      fleetId: 'fleet-b',
      deviceIds: ['device-iphone-2'],
      runId: 'run_2',
    });

    // Drain at the LATER of the two due times, not the first fleet's.
    //
    // The backoff draws FULL jitter — uniform in `[0, ceiling)`, `apns.client.ts`
    // — so these two notices get independent `nextAttemptAt` values. Sweeping at
    // the first one's time only caught the second when it happened to jitter
    // earlier, which is a coin flip: this case failed roughly one run in three
    // and passed on re-run, which reads exactly like infrastructure flakiness and
    // is not. What the case is about is that one sweep crosses fleets, so the
    // sweep has to happen at a moment both are actually due.
    const owed = [
      ...(await notices.listByFleet(FLEET, 10)),
      ...(await notices.listByFleet('fleet-b', 10)),
    ];
    const bothDue = Math.max(...owed.map((n) => n.nextAttemptAt ?? NOW));
    await expect(stack.drain.drainOnce(bothDue)).resolves.toBe(2);
  });

  // The timer callback must never reject: an unhandled rejection out of a Nest
  // interval takes down the process this drain exists to protect.
  it('survives a store that throws under it', async () => {
    const notices = new MemoryRunNoticeStore();
    jest.spyOn(notices, 'claimDue').mockRejectedValue(new Error('mongo is down'));
    const stack = rig(notices, await pairedDevice(), new FakeApns());

    await expect(stack.drain.sweep()).resolves.toBeUndefined();
  });
  // ── the two producers that had no outbox (DOS-delivery-observability) ──────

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

  /**
   * A2: the property `DOS-apns-resilience` §8.1 said a budget notice did not
   * have. Same restart shape as the run case above — the stack that failed the
   * send is discarded entirely and a new one on the same outbox delivers it.
   */
  it('delivers a budget notice a discarded process failed to send', async () => {
    const notices = new MemoryRunNoticeStore();
    const devices = await pairedDevice();

    const failing = new FakeApns();
    failing.outcome = 'failed';
    await rig(notices, devices, failing).outbox.enqueue({
      channel: 'budget',
      fleetId: FLEET,
      kind: 'breach',
      title: 'openai budget breached',
      body: 'Spending has passed the limit you set.',
      payload: { provider: 'openai' },
      createdAt: NOW,
    });

    const [owed] = await notices.listByFleet(FLEET, 10);
    expect(owed).toMatchObject({ channel: 'budget', sentAt: null, deadAt: null });

    const restarted = rig(notices, devices, new FakeApns());
    await expect(restarted.drain.drainOnce(owed?.nextAttemptAt ?? NOW)).resolves.toBe(1);

    const [delivered] = await notices.listByFleet(FLEET, 10);
    expect(delivered?.sentAt).toEqual(expect.any(Number));
    expect(restarted.apns.sends).toBe(1);
  });

  /**
   * A7, at the level it can actually go wrong.
   *
   * A budget notice addresses the WHOLE FLEET, and the row stores `null` rather
   * than `[]` for that reason — `PushService.alertDevices` treats an empty list
   * as "nobody" and the two must never collapse. The proof is that a device the
   * notice never named still receives it, which only the real fan-out can show.
   */
  it('sends a drained budget notice to every device in the fleet', async () => {
    const notices = new MemoryRunNoticeStore();
    const devices = await pairedDevice([
      { fleetId: FLEET, deviceId: DEVICE, token: TOKEN },
      { fleetId: FLEET, deviceId: 'device-mac-1', token: 'c'.repeat(64) },
    ]);

    const failing = new FakeApns();
    failing.outcome = 'failed';
    await rig(notices, devices, failing).outbox.enqueue({
      channel: 'budget',
      fleetId: FLEET,
      kind: 'warn',
      title: 't',
      body: 'b',
      payload: { provider: 'openai' },
      createdAt: NOW,
    });

    const restarted = rig(notices, devices, new FakeApns());
    const [owed] = await notices.listByFleet(FLEET, 10);
    await restarted.drain.drainOnce(owed?.nextAttemptAt ?? NOW);

    // Two tokens in the fleet, two sends — not the one device the row could have
    // been narrowed to, and not zero.
    expect(restarted.apns.sends).toBe(2);
  });

  /**
   * A3. The `end` is the update that matters: a Live Activity that never
   * receives one sits on the lock screen until iOS's own stale timer.
   */
  it('delivers a Live Activity a discarded process failed to send', async () => {
    const notices = new MemoryRunNoticeStore();
    const devices = await activityDevice();

    const failing = new FakeApns();
    failing.outcome = 'failed';
    await rig(notices, devices, failing).activity.update({
      fleetId: FLEET,
      runId: 'run_1',
      state: { ...STATE, isLive: false },
      event: 'end',
      dismissAtMillis: NOW + 60_000,
    });

    const [owed] = await notices.listByFleet(FLEET, 10);
    expect(owed).toMatchObject({ channel: 'activity', sentAt: null, deadAt: null });

    const restarted = rig(notices, devices, new FakeApns());
    await expect(restarted.drain.drainOnce(owed?.nextAttemptAt ?? NOW)).resolves.toBe(1);

    const [delivered] = await notices.listByFleet(FLEET, 10);
    expect(delivered?.sentAt).toEqual(expect.any(Number));
    expect(restarted.apns.sends).toBe(1);
  });

  /**
   * The supersede, through the drain rather than through the store alone.
   *
   * What a retry must never do is deliver a stale snapshot: two failed updates
   * for one run leave ONE row, and the sweep that finally lands sends the newest
   * state exactly once.
   */
  it('drains one Live Activity for a run however many updates failed', async () => {
    const notices = new MemoryRunNoticeStore();
    const devices = await activityDevice();
    const failing = new FakeApns();
    failing.outcome = 'failed';
    const stack = rig(notices, devices, failing);

    await stack.activity.update({ fleetId: FLEET, runId: 'run_1', state: STATE, event: 'update' });
    await stack.activity.update({
      fleetId: FLEET,
      runId: 'run_1',
      state: { ...STATE, done: 3, isLive: false },
      event: 'end',
    });

    const rows = await notices.listByFleet(FLEET, 10);
    expect(rows).toHaveLength(1);

    const restarted = rig(notices, devices, new FakeApns());
    await expect(restarted.drain.drainOnce(rows[0]?.nextAttemptAt ?? NOW)).resolves.toBe(1);
    expect(restarted.apns.sends).toBe(1);
  });

  /** One drain, three channels — the brief's "one outbox, not three", swept. */
  it('drains all three channels in one sweep', async () => {
    const notices = new MemoryRunNoticeStore();
    const devices = await activityDevice();
    const failing = new FakeApns();
    failing.outcome = 'failed';
    const stack = rig(notices, devices, failing);

    await stack.notifier.notify(NOTICE);
    await stack.outbox.enqueue({
      channel: 'budget',
      fleetId: FLEET,
      kind: 'warn',
      title: 't',
      body: 'b',
      payload: { provider: 'openai' },
      createdAt: NOW,
    });
    await stack.activity.update({ fleetId: FLEET, runId: 'run_1', state: STATE, event: 'update' });

    const rows = await notices.listByFleet(FLEET, 10);
    expect(rows.map((r) => r.channel).sort()).toEqual(['activity', 'budget', 'run']);

    const due = Math.max(...rows.map((r) => r.nextAttemptAt));
    await expect(rig(notices, devices, new FakeApns()).drain.drainOnce(due)).resolves.toBe(3);
  });
});
