import {
  liveActivityContentState,
  type DevicePushToken,
  type PushDelivery,
} from '@dossier/contract';
import { MemoryDeviceStore } from '../persistence/memory.stores';
import type { DeviceDoc } from '../pairing/ports';
import type { ApnsClient, ApnsRequest, ApnsResult } from './apns.client';
import { ApnsRunNotifier } from './apns.run-notifier';
import { PushAndEmailBudgetNotifier } from './budget.push-notifier';
import { PushService } from './push.service';
import type { EmailDelivery, HttpBudgetNotifier } from '../budgets/budget.notifier';

/**
 * The fan-out: who is reached, and what happens to a token that has died.
 *
 * `ApnsClient` is stubbed here and only here — it has its own suite against a
 * real HTTP/2 server, and what this suite is about is the registry consequence
 * of an outcome rather than how the outcome was obtained.
 */

const T0 = Date.UTC(2026, 7, 9, 10, 15, 0);
const FLEET = 'flt_test';

function hex(n: number): string {
  return n.toString(16).padStart(4, '0').repeat(16);
}

const PHONE_ALERT = hex(1);
const MAC_ALERT = hex(2);
const ACTIVITY = hex(3);

class StubApns {
  configured = true;
  readonly sent: ApnsRequest[] = [];
  /** Outcome per token, defaulting to `sent`. */
  outcomes = new Map<string, ApnsResult>();

  send(request: ApnsRequest): Promise<ApnsResult> {
    this.sent.push(request);
    return Promise.resolve(
      this.outcomes.get(request.token) ?? { outcome: 'sent', reason: null, status: 200 },
    );
  }
}

function device(overrides: Partial<DeviceDoc> & Pick<DeviceDoc, 'id' | 'name'>): DeviceDoc {
  return {
    fleetId: FLEET,
    kind: 'ios',
    credentialHmac: `hmac-${overrides.id}`,
    pairedAt: T0 - 86_400_000,
    lastSeenAt: T0 - 3_000,
    keyCount: 0,
    signedInRunners: 0,
    runningCount: 0,
    ...overrides,
  };
}

function token(overrides: Partial<DevicePushToken> & Pick<DevicePushToken, 'kind' | 'token'>) {
  return { runId: null, environment: 'sandbox' as const, registeredAt: T0, ...overrides };
}

async function build(options: { registered?: boolean } = {}) {
  const store = new MemoryDeviceStore();
  await store.insert(device({ id: 'd-phone', name: 'iPhone (Luke)' }));
  await store.insert(device({ id: 'd-studio', name: 'Studio Mac', kind: 'mac' }));

  if (options.registered !== false) {
    await store.registerPushToken(FLEET, 'd-phone', token({ kind: 'alert', token: PHONE_ALERT }));
    await store.registerPushToken(FLEET, 'd-studio', token({ kind: 'alert', token: MAC_ALERT }));
    await store.registerPushToken(
      FLEET,
      'd-phone',
      token({ kind: 'liveActivityUpdate', token: ACTIVITY, runId: 'run_1' }),
    );
  }

  const apns = new StubApns();
  const service = new PushService(apns as unknown as ApnsClient, store);
  return { store, apns, service };
}

const LIVE_STATE = liveActivityContentState({
  runId: 'run_1',
  title: 'Vector DB memory claims',
  machine: 'Studio Mac',
  elapsed: 732,
  startedAtMillis: T0,
  running: 2,
  done: 3,
  retrying: 1,
  isLive: true,
});

describe('alerting devices', () => {
  it('reaches every registered device in the fleet when none is named', async () => {
    const { service, apns } = await build();
    const delivery = await service.alertDevices({
      fleetId: FLEET,
      title: 'One question before I spend',
      body: 'Tap to answer',
    });

    expect(delivery.sent).toBe(2);
    expect(delivery.unaddressable).toBe(false);
    expect(apns.sent.map((r) => r.token).sort()).toEqual([PHONE_ALERT, MAC_ALERT].sort());
    // Never the Activity token: an alert to a Live Activity token is not an
    // alert, and the topic would be wrong for it.
    expect(apns.sent.map((r) => r.token)).not.toContain(ACTIVITY);
  });

  it('reaches only the devices named', async () => {
    const { service, apns } = await build();
    await service.alertDevices({
      fleetId: FLEET,
      deviceIds: ['d-phone'],
      title: 't',
      body: 'b',
    });
    expect(apns.sent.map((r) => r.token)).toEqual([PHONE_ALERT]);
  });

  /**
   * Omitted and empty are different, and conflating them is the loudest
   * possible bug.
   *
   * `routeQuestion` returns an empty list when nobody should be disturbed. If
   * empty meant "everyone", a question deliberately routed to nobody would
   * become a fleet-wide banner. Asserted as a pair, because either half alone
   * would pass under the wrong implementation.
   */
  it('treats an empty device list as nobody and an omitted one as everyone', async () => {
    const { service, apns } = await build();

    const toNobody = await service.alertDevices({
      fleetId: FLEET,
      deviceIds: [],
      title: 't',
      body: 'b',
    });
    expect(apns.sent).toHaveLength(0);
    expect(toNobody.unaddressable).toBe(true);

    const toEveryone = await service.alertDevices({ fleetId: FLEET, title: 't', body: 'b' });
    expect(apns.sent).toHaveLength(2);
    expect(toEveryone.sent).toBe(2);
  });

  /**
   * The state `DOS-keys-budgets` was right to report, kept meaning exactly what
   * it said: nobody to send to, which is not a failure and not a success.
   */
  it('reports unaddressable when no device has registered', async () => {
    const { service, apns } = await build({ registered: false });
    const delivery = await service.alertDevices({ fleetId: FLEET, title: 't', body: 'b' });
    expect(delivery).toEqual({
      sent: 0,
      dead: 0,
      failed: 0,
      unconfigured: 0,
      unaddressable: true,
    });
    expect(apns.sent).toHaveLength(0);
  });

  /** A7: an unconfigured transport says so and never counts a send. */
  it('reports unconfigured once per addressee and sends nothing', async () => {
    const { service, apns } = await build();
    apns.configured = false;
    const delivery = await service.alertDevices({ fleetId: FLEET, title: 't', body: 'b' });
    expect(delivery.unconfigured).toBe(2);
    expect(delivery.sent).toBe(0);
    expect(delivery.unaddressable).toBe(false);
    expect(apns.sent).toHaveLength(0);
  });

  it('carries the custom keys beside aps, where APNs requires them', async () => {
    const { service, apns } = await build();
    await service.alertDevices({
      fleetId: FLEET,
      deviceIds: ['d-phone'],
      title: 't',
      body: 'b',
      data: { runId: 'run_1', kind: 'question' },
    });
    const payload = apns.sent[0]?.payload as Record<string, unknown>;
    expect(payload.runId).toBe('run_1');
    expect((payload.aps as Record<string, unknown>).runId).toBeUndefined();
  });
});

describe('dead tokens (A1)', () => {
  it('prunes a dead token and leaves a merely-failed one alone', async () => {
    const { service, apns, store } = await build();
    apns.outcomes.set(PHONE_ALERT, {
      outcome: 'dead',
      reason: 'Unregistered',
      status: 410,
    });
    apns.outcomes.set(MAC_ALERT, {
      outcome: 'failed',
      reason: 'ServiceUnavailable',
      status: 503,
    });

    const delivery = await service.alertDevices({ fleetId: FLEET, title: 't', body: 'b' });
    expect(delivery.dead).toBe(1);
    expect(delivery.failed).toBe(1);

    const held = await store.listPushTokens(FLEET, { kinds: ['alert'] });
    expect(held.map((h) => h.token.token)).toEqual([MAC_ALERT]);
  });

  it('does not retry a pruned token on the next send', async () => {
    const { service, apns, store } = await build();
    apns.outcomes.set(PHONE_ALERT, { outcome: 'dead', reason: 'Unregistered', status: 410 });

    await service.alertDevices({ fleetId: FLEET, title: 't', body: 'b' });
    apns.sent.length = 0;
    await service.alertDevices({ fleetId: FLEET, title: 't', body: 'b' });

    expect(apns.sent.map((r) => r.token)).toEqual([MAC_ALERT]);
    expect(await store.listPushTokens(FLEET, { deviceIds: ['d-phone'], kinds: ['alert'] })).toEqual(
      [],
    );
  });
});

describe('updating a Live Activity', () => {
  it('addresses the run rather than a device, and only its update tokens', async () => {
    const { service, apns } = await build();
    const delivery = await service.updateLiveActivity({
      fleetId: FLEET,
      runId: 'run_1',
      state: LIVE_STATE,
      event: 'update',
      nowMillis: T0 + 732_000,
      staleAtMillis: T0 + 1_032_000,
    });

    expect(delivery.sent).toBe(1);
    expect(apns.sent).toHaveLength(1);
    expect(apns.sent[0]?.token).toBe(ACTIVITY);
    expect(apns.sent[0]?.kind).toBe('liveActivityUpdate');
    expect(apns.sent[0]?.event).toBe('update');
    // One collapse id per run, so a superseded frame replaces rather than queues.
    expect(apns.sent[0]?.collapseId).toBe('run_1');
  });

  it('sends nothing for a run whose Activity was never registered', async () => {
    const { service, apns } = await build();
    const delivery = await service.updateLiveActivity({
      fleetId: FLEET,
      runId: 'run_other',
      state: LIVE_STATE,
      event: 'update',
    });
    expect(delivery.unaddressable).toBe(true);
    expect(apns.sent).toHaveLength(0);
  });

  it('carries a dismissal date on an end and never on an update (A5)', async () => {
    const { service, apns } = await build();

    await service.updateLiveActivity({
      fleetId: FLEET,
      runId: 'run_1',
      state: LIVE_STATE,
      event: 'update',
      nowMillis: T0,
      dismissAtMillis: T0 + 900_000,
    });
    const update = (apns.sent[0]?.payload as { aps: Record<string, unknown> }).aps;
    expect(update['dismissal-date']).toBeUndefined();

    apns.sent.length = 0;
    await service.updateLiveActivity({
      fleetId: FLEET,
      runId: 'run_1',
      state: { ...LIVE_STATE, isLive: false, terminalNote: 'Report ready' },
      event: 'end',
      nowMillis: T0,
      dismissAtMillis: T0 + 900_000,
      alert: { title: 'Report ready', body: 'Five vendors publish figures.' },
    });
    const end = (apns.sent[0]?.payload as { aps: Record<string, unknown> }).aps;
    expect(end.event).toBe('end');
    expect(end['dismissal-date']).toBe(Math.floor((T0 + 900_000) / 1000));
  });

  /**
   * A progress frame is worthless once superseded; an ending is not. So they do
   * not get the same expiry, and a phone that was in a tunnel gets the ending
   * rather than an hour of stale run states.
   */
  it('expires a progress update sooner than an ending', async () => {
    const { service, apns } = await build();
    await service.updateLiveActivity({
      fleetId: FLEET,
      runId: 'run_1',
      state: LIVE_STATE,
      event: 'update',
      nowMillis: T0,
    });
    await service.updateLiveActivity({
      fleetId: FLEET,
      runId: 'run_1',
      state: LIVE_STATE,
      event: 'end',
      nowMillis: T0,
    });
    const [update, end] = apns.sent;
    expect(update?.expirationSeconds).toBeLessThan(Number(end?.expirationSeconds));
  });
});

describe('ApnsRunNotifier', () => {
  it('puts a run notice on the wire, with the run and kind the client reads', async () => {
    const { service, apns } = await build();
    const notifier = new ApnsRunNotifier(service);

    await notifier.notify({
      fleetId: FLEET,
      deviceIds: ['d-phone', 'd-studio'],
      title: 'One question before I spend',
      body: 'What decision does this inform?',
      runId: 'run_1',
      kind: 'question',
    });

    expect(apns.sent).toHaveLength(2);
    const payload = apns.sent[0]?.payload as Record<string, unknown>;
    expect(payload.runId).toBe('run_1');
    expect(payload.kind).toBe('question');
    expect(apns.sent[0]?.collapseId).toBe('run_1:question');
  });

  /**
   * The port's own rule, preserved: a failure to notify must never fail a run.
   * `RunsService` already voids the call, and this class must not be the thing
   * that makes voiding necessary.
   */
  it('never throws, even when every token is dead', async () => {
    const { service, apns } = await build();
    apns.outcomes.set(PHONE_ALERT, { outcome: 'dead', reason: 'Unregistered', status: 410 });
    apns.outcomes.set(MAC_ALERT, { outcome: 'dead', reason: 'Unregistered', status: 410 });

    await expect(
      new ApnsRunNotifier(service).notify({
        fleetId: FLEET,
        deviceIds: [],
        title: 't',
        body: 'b',
        runId: 'run_1',
        kind: 'landed',
      }),
    ).resolves.toBeUndefined();
  });
});

describe('PushAndEmailBudgetNotifier (A2)', () => {
  class StubEmail {
    result: EmailDelivery = { outcome: 'unaddressable' };
    calls = 0;
    deliver(): Promise<EmailDelivery> {
      this.calls += 1;
      return Promise.resolve(this.result);
    }
  }

  const NOTICE = {
    fleetId: FLEET,
    provider: 'gemini' as const,
    kind: 'warn' as const,
    title: 'Gemini is at 80% of its monthly budget',
    body: '$19.84 of $24.80 spent.',
  };

  async function notifier(options: { registered?: boolean } = {}) {
    const built = await build(options);
    const email = new StubEmail();
    return {
      ...built,
      email,
      notifier: new PushAndEmailBudgetNotifier(
        built.service,
        email as unknown as HttpBudgetNotifier,
      ),
    };
  }

  /**
   * The acceptance criterion, exactly: a fleet with a paired phone and NO
   * account. Before this feature the only registry was keyed on an account, so
   * this fleet reported `unaddressable` — correct about its own knowledge and
   * wrong about the product.
   */
  it('reaches a phone in a fleet that has no account at all', async () => {
    const { notifier: subject, apns, email } = await notifier();
    email.result = { outcome: 'unaddressable' };

    await subject.send(NOTICE);

    expect(apns.sent).toHaveLength(2);
    expect(email.calls).toBe(1);
  });

  it('sends over both channels and does not let one failing take the other down', async () => {
    const { notifier: subject, apns, email } = await notifier();
    email.result = { outcome: 'failed', reason: 'web app down' };

    await expect(subject.send(NOTICE)).resolves.toBeUndefined();
    expect(apns.sent).toHaveLength(2);
  });

  it('collapses on the provider and kind, so a creeping warn replaces its banner', async () => {
    const { notifier: subject, apns } = await notifier();
    await subject.send(NOTICE);
    expect(apns.sent[0]?.collapseId).toBe('budget:gemini:warn');
    const payload = apns.sent[0]?.payload as Record<string, unknown>;
    expect(payload.kind).toBe('budget:warn');
    expect(payload.provider).toBe('gemini');
  });

  it('still says nobody was reached when both channels have nobody', async () => {
    const { notifier: subject, apns, email } = await notifier({ registered: false });
    email.result = { outcome: 'unaddressable' };
    await expect(subject.send(NOTICE)).resolves.toBeUndefined();
    expect(apns.sent).toHaveLength(0);
    expect(email.calls).toBe(1);
  });

  /**
   * The dishonesty this guards against: `HttpBudgetNotifier.send` used to return
   * void and swallow "unconfigured", so a merged `unaddressable` would have gone
   * false for a delivery that never happened. `deliver` reports instead.
   */
  it('does not count an unconfigured email hop as a reach', async () => {
    const { notifier: subject, email, service } = await notifier({ registered: false });
    email.result = { outcome: 'unconfigured' };

    const merged: PushDelivery = await service.alertDevices({
      fleetId: FLEET,
      title: 't',
      body: 'b',
    });
    expect(merged.unaddressable).toBe(true);
    await expect(subject.send(NOTICE)).resolves.toBeUndefined();
  });
});
