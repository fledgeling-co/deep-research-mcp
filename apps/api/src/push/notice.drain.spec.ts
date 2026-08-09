import { NOTICE_CLAIM_LEASE_MS, NOTICE_MAX_ATTEMPTS } from '@dossier/contract';
import { MemoryDeviceStore } from '../persistence/memory.stores';
import { MemoryRunNoticeStore } from '../persistence/run.memory.stores';
import type { DeviceStore } from '../pairing/ports';
import { ApnsClient } from './apns.client';
import { ApnsRunNotifier } from './apns.run-notifier';
import { DurableRunNotifier } from './durable.run-notifier';
import { NoticeDrain } from './notice.drain';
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
  const notifier = new DurableRunNotifier(notices, sender);
  return { apns, devices, notices, notifier, drain: new NoticeDrain(notices, notifier) };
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

    const [owed] = await notices.listByFleet(FLEET, 10);
    await expect(stack.drain.drainOnce(owed?.nextAttemptAt ?? NOW)).resolves.toBe(2);
  });

  // The timer callback must never reject: an unhandled rejection out of a Nest
  // interval takes down the process this drain exists to protect.
  it('survives a store that throws under it', async () => {
    const notices = new MemoryRunNoticeStore();
    jest.spyOn(notices, 'claimDue').mockRejectedValue(new Error('mongo is down'));
    const stack = rig(notices, await pairedDevice(), new FakeApns());

    await expect(stack.drain.sweep()).resolves.toBeUndefined();
  });
});
