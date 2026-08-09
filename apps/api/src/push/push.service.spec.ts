import {
  APNS_COLLAPSE_ID_MAX_BYTES,
  liveActivityContentState,
  type DevicePushToken,
  type PushDelivery,
} from '@dossier/contract';
import { MemoryDeviceStore } from '../persistence/memory.stores';
import type { DeviceDoc } from '../pairing/ports';
import type { ApnsClient, ApnsRequest, ApnsResult } from './apns.client';
import { ApnsRunNotifier } from './apns.run-notifier';
import { PushAndEmailBudgetNotifier } from './budget.push-notifier';
import { NoticeDrain } from './notice.drain';
import { NoticeOutbox } from './notice.outbox';
import { PushService } from './push.service';
import { MemoryRunNoticeStore } from '../persistence/run.memory.stores';
import type { EmailDelivery, HttpBudgetNotifier } from '../budgets/budget.notifier';
import { MemoryFleetLinkStore } from '../persistence/billing.memory.stores';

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
      rejected: 0,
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

  /**
   * A1 inverted, and the reason `rejected` is a separate outcome from `dead`:
   * both mean "do not retry", and only one of them means the token is bad. A
   * `PayloadTooLarge` is something WE sent, and pruning a working device's
   * registration because of it would unsubscribe a phone for our own mistake.
   */
  it('never prunes a token APNs rejected the request for', async () => {
    const { service, apns, store } = await build();
    apns.outcomes.set(PHONE_ALERT, {
      outcome: 'rejected',
      reason: 'PayloadTooLarge',
      status: 413,
    });

    const delivery = await service.alertDevices({ fleetId: FLEET, title: 't', body: 'b' });
    expect(delivery.rejected).toBe(1);
    expect(delivery.dead).toBe(0);

    const held = await store.listPushTokens(FLEET, { kinds: ['alert'] });
    expect(held.map((h) => h.token.token).sort()).toEqual([MAC_ALERT, PHONE_ALERT].sort());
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
   * The bug the collapse-id half of `DOS-apns-resilience` exists for.
   *
   * A run id is `z.string().max(64)` and `apns-collapse-id` caps at 64 bytes, so
   * `${runId}:question` was a 73-byte header — answered with `400 BadCollapseId`
   * on the one path a person is actually blocked on, and (before slice 3)
   * retried five times over fifteen minutes before being buried.
   */
  it('keeps the collapse id inside the header limit for a maximum-length run id', async () => {
    const { service, apns } = await build();
    const notifier = new ApnsRunNotifier(service);
    const longRunId = 'run_'.padEnd(64, 'f');

    await notifier.notify({
      fleetId: FLEET,
      deviceIds: ['d-phone'],
      title: 't',
      body: 'b',
      runId: longRunId,
      kind: 'question',
    });

    const collapseId = apns.sent[0]?.collapseId ?? '';
    expect(`${longRunId}:question`.length).toBeGreaterThan(APNS_COLLAPSE_ID_MAX_BYTES);
    expect(new TextEncoder().encode(collapseId).length).toBeLessThanOrEqual(
      APNS_COLLAPSE_ID_MAX_BYTES,
    );
  });

  /** Two kinds of one run stay two notifications, shortened or not. */
  it('never collapses two kinds of the same run into one notice', async () => {
    const { service, apns } = await build();
    const notifier = new ApnsRunNotifier(service);
    const longRunId = 'run_'.padEnd(64, 'f');

    for (const kind of ['question', 'landed']) {
      await notifier.notify({
        fleetId: FLEET,
        deviceIds: ['d-phone'],
        title: 't',
        body: 'b',
        runId: longRunId,
        kind,
      });
    }

    const [question, landed] = apns.sent;
    expect(question?.collapseId).not.toBe(landed?.collapseId);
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
    /** What the notifier handed over, so the resolved account is inspectable. */
    lastNotice: { fleetId: string; accountId?: string } | null = null;
    deliver(notification: { fleetId: string; accountId?: string }): Promise<EmailDelivery> {
      this.calls += 1;
      this.lastNotice = notification;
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

  async function notifier(options: { registered?: boolean; linkedTo?: string } = {}) {
    const built = await build(options);
    const email = new StubEmail();
    // A real store rather than a stub: the resolution this notifier now does is
    // the whole of `DOS-fleet-account-link`'s A4, and driving the store that
    // actually decides it is what makes the case mean something.
    const links = new MemoryFleetLinkStore();
    if (options.linkedTo !== undefined) await links.link(FLEET, options.linkedTo);
    // The push leg now goes through the outbox rather than straight at the
    // transport (`DOS-delivery-observability`), so the notifier is built over a
    // real one. Every assertion below still reads the fake APNs client — which
    // is the point: routing a budget notice through store-and-forward must not
    // change what lands on the wire.
    const notices = new MemoryRunNoticeStore();
    const outbox = new NoticeOutbox(notices, new ApnsRunNotifier(built.service));
    return {
      ...built,
      email,
      links,
      notices,
      drain: new NoticeDrain(notices, outbox),
      notifier: new PushAndEmailBudgetNotifier(
        outbox,
        email as unknown as HttpBudgetNotifier,
        links,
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

  /**
   * A8: the email leg is sent once and never replayed.
   *
   * The outbox retries a whole notice, so the temptation is to put both channels
   * in it. A retried budget notice would then re-send an email that already
   * arrived — and a duplicate breach email is a worse defect than a missed one,
   * because the person has already been told and the second copy reads as a
   * second breach. Only the push leg is stored (spec §5), and this is the case
   * that says so: the push fails, the drain retries it, the email count does not
   * move.
   */
  it('retries only the push when a budget notice is drained, never the email', async () => {
    const { notifier: subject, apns, email, notices, drain } = await notifier();
    email.result = { outcome: 'sent', emailed: 1 };
    for (const t of [PHONE_ALERT, MAC_ALERT]) {
      apns.outcomes.set(t, { outcome: 'failed', reason: 'ServiceUnavailable', status: 503 });
    }

    await subject.send(NOTICE);
    expect(email.calls).toBe(1);
    const sentInline = apns.sent.length;

    const [owed] = await notices.listByFleet(FLEET, 10);
    expect(owed).toMatchObject({ channel: 'budget', sentAt: null, deadAt: null });

    apns.outcomes.clear();
    await expect(drain.drainOnce(owed?.nextAttemptAt ?? 0)).resolves.toBe(1);

    // The push went out again; the email did not.
    expect(apns.sent.length).toBeGreaterThan(sentInline);
    expect(email.calls).toBe(1);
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

  // ── the account ↔ fleet link (DOS-fleet-account-link A4) ─────────────────

  /**
   * The whole reason `DOS-fleet-account-link` exists.
   *
   * `deliverBudgetNotice` could only ever address an account that had claimed a
   * report from the fleet, and its own comment said so. A fleet whose owner
   * signed in, subscribed and attached their machines — but had claimed nothing
   * — was `unaddressable`. The link is resolved here, in the app that owns it,
   * and travels with the notice.
   */
  it('attaches the account a fleet is linked to (A4)', async () => {
    const { notifier: subject, email } = await notifier({ linkedTo: 'acct_luke' });
    email.result = { outcome: 'sent', emailed: 1 };

    await subject.send(NOTICE);

    expect(email.lastNotice?.accountId).toBe('acct_luke');
  });

  it('attaches nothing for a fleet nobody has linked', async () => {
    const { notifier: subject, email } = await notifier();
    await subject.send(NOTICE);

    expect(email.lastNotice).not.toBeNull();
    expect(email.lastNotice?.accountId).toBeUndefined();
  });

  it('never attaches another account than the one holding the fleet', async () => {
    const { notifier: subject, email, links } = await notifier({ linkedTo: 'acct_first' });
    // A second account claims and is refused; the notice must still address the
    // account that actually holds the fleet.
    expect(await links.link(FLEET, 'acct_second')).toBe('owned-elsewhere');

    await subject.send(NOTICE);
    expect(email.lastNotice?.accountId).toBe('acct_first');
  });

  /**
   * A budget breach going unsent because a lookup failed would be worse than
   * losing the link, so the resolution degrades to what delivery was before this
   * item rather than throwing.
   */
  it('still delivers when the link lookup fails', async () => {
    const { notifier: subject, email, links } = await notifier();
    jest.spyOn(links, 'accountFor').mockRejectedValue(new Error('mongo is down'));

    await expect(subject.send(NOTICE)).resolves.toBeUndefined();
    expect(email.calls).toBe(1);
    expect(email.lastNotice?.accountId).toBeUndefined();
  });
});
