import { MAX_TOKENS_PER_DEVICE, type DevicePushToken } from '@dossier/contract';
import { MemoryDeviceStore } from '../persistence/memory.stores';
import type { CloudEntitlement, DeviceDoc, Entitlements } from '../pairing/ports';
import { DevicesService } from './devices.service';

/**
 * The device push-token registry.
 *
 * Driven through the in-memory store rather than a mocked model, for the reason
 * `pairing/ports.ts` states: the correctness here is an OUTCOME — a token that
 * is registered twice is held once; a dead token is gone wherever it was; a
 * device holding more than the cap does not exist — and a mock asserts that a
 * query was shaped a certain way instead.
 */

const T0 = Date.UTC(2026, 7, 9, 10, 15, 0);
const FLEET = 'flt_test';
const OTHER_FLEET = 'flt_other';

function hex(seed: string): string {
  return seed.repeat(64).slice(0, 64).replace(/[^0-9a-f]/g, '0');
}

const PHONE_TOKEN = hex('a1b2');
const MAC_TOKEN = hex('c3d4');
const ACTIVITY_TOKEN = hex('e5f6');

class StubEntitlements implements Entitlements {
  forFleet(): Promise<CloudEntitlement> {
    return Promise.resolve({ available: false, unavailableReason: 'no subscription' });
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

async function build(docs: DeviceDoc[]) {
  const store = new MemoryDeviceStore();
  for (const doc of docs) await store.insert(doc);
  return { store, service: new DevicesService(store, new StubEntitlements()) };
}

const PHONE = device({ id: 'd-phone', name: 'iPhone (Luke)' });
const MAC = device({ id: 'd-studio', name: 'Studio Mac', kind: 'mac', keyCount: 4 });

describe('registering a push token', () => {
  it('stores it against the caller and reports a count, never the token', async () => {
    const { service, store } = await build([PHONE]);

    const result = await service.registerPushToken(
      FLEET,
      'd-phone',
      { kind: 'alert', token: PHONE_TOKEN, runId: null, environment: 'sandbox' },
      T0,
    );

    expect(result).toEqual({ tokens: 1 });
    expect(JSON.stringify(result)).not.toContain(PHONE_TOKEN);

    const held = await store.listPushTokens(FLEET, { deviceIds: ['d-phone'] });
    expect(held).toHaveLength(1);
    expect(held[0]?.token.registeredAt).toBe(T0);
  });

  it('refuses a device that is not in the fleet', async () => {
    const { service } = await build([PHONE]);
    const result = await service.registerPushToken(
      OTHER_FLEET,
      'd-phone',
      { kind: 'alert', token: PHONE_TOKEN, runId: null, environment: 'sandbox' },
      T0,
    );
    expect(result).toBeNull();
  });

  /**
   * A phone registers on every launch. Without replacement the array grows one
   * row per launch until the cap evicts the live run's Activity token — the
   * cheapest way to break exactly the notification the feature exists for.
   */
  it('is idempotent on the token, so re-registering does not accumulate', async () => {
    const { service, store } = await build([PHONE]);
    for (let i = 0; i < 5; i += 1) {
      await service.registerPushToken(
        FLEET,
        'd-phone',
        { kind: 'alert', token: PHONE_TOKEN, runId: null, environment: 'sandbox' },
        T0 + i,
      );
    }
    const held = await store.listPushTokens(FLEET, {});
    expect(held).toHaveLength(1);
    // The newest registration wins, so a refreshed one is not stale on arrival.
    expect(held[0]?.token.registeredAt).toBe(T0 + 4);
  });

  /**
   * A run id on anything but a per-Activity token would make a lookup by run
   * return device tokens that have nothing to do with that Activity.
   */
  it('keeps a run id only on a Live Activity update token', async () => {
    const { service, store } = await build([PHONE]);

    await service.registerPushToken(
      FLEET,
      'd-phone',
      { kind: 'alert', token: PHONE_TOKEN, runId: 'run_1', environment: 'sandbox' },
      T0,
    );
    await service.registerPushToken(
      FLEET,
      'd-phone',
      { kind: 'liveActivityStart', token: MAC_TOKEN, runId: 'run_1', environment: 'sandbox' },
      T0,
    );
    await service.registerPushToken(
      FLEET,
      'd-phone',
      {
        kind: 'liveActivityUpdate',
        token: ACTIVITY_TOKEN,
        runId: 'run_1',
        environment: 'sandbox',
      },
      T0,
    );

    const byRun = await store.listPushTokens(FLEET, { runId: 'run_1' });
    expect(byRun.map((r) => r.token.kind)).toEqual(['liveActivityUpdate']);
  });

  it('caps what one device may hold, evicting the oldest', async () => {
    const { service, store } = await build([PHONE]);
    for (let i = 0; i < MAX_TOKENS_PER_DEVICE + 5; i += 1) {
      await service.registerPushToken(
        FLEET,
        'd-phone',
        {
          kind: 'liveActivityUpdate',
          token: hex(String(i).padStart(4, '0')) + i.toString(16).padStart(4, '0'),
          runId: `run_${i}`,
          environment: 'sandbox',
        },
        T0 + i,
      );
    }
    const held = await store.listPushTokens(FLEET, {});
    expect(held).toHaveLength(MAX_TOKENS_PER_DEVICE);
    // The newest survives: the live run's token must be the last thing to go.
    expect(held.at(-1)?.token.runId).toBe(`run_${MAX_TOKENS_PER_DEVICE + 4}`);
    expect(held.map((h) => h.token.runId)).not.toContain('run_0');
  });
});

describe('revoking', () => {
  it('removes the token and reports whether it was there', async () => {
    const { service, store } = await build([PHONE]);
    await service.registerPushToken(
      FLEET,
      'd-phone',
      { kind: 'alert', token: PHONE_TOKEN, runId: null, environment: 'sandbox' },
      T0,
    );

    expect(await service.revokePushToken(FLEET, 'd-phone', PHONE_TOKEN)).toBe(true);
    expect(await store.listPushTokens(FLEET, {})).toHaveLength(0);
    // Idempotent: a retry of a revocation is not an error.
    expect(await service.revokePushToken(FLEET, 'd-phone', PHONE_TOKEN)).toBe(false);
  });

  it('cannot revoke across fleets', async () => {
    const { service, store } = await build([PHONE]);
    await service.registerPushToken(
      FLEET,
      'd-phone',
      { kind: 'alert', token: PHONE_TOKEN, runId: null, environment: 'sandbox' },
      T0,
    );
    expect(await service.revokePushToken(OTHER_FLEET, 'd-phone', PHONE_TOKEN)).toBe(false);
    expect(await store.listPushTokens(FLEET, {})).toHaveLength(1);
  });
});

describe('the token lifecycle around the device', () => {
  /**
   * The reason the token is a field on the device rather than its own
   * collection: unpairing has to revoke it, and here that is a property of the
   * storage rather than something a handler must remember.
   */
  it('unpairing revokes every token the device held', async () => {
    const { service, store } = await build([PHONE, MAC]);
    await service.registerPushToken(
      FLEET,
      'd-phone',
      { kind: 'alert', token: PHONE_TOKEN, runId: null, environment: 'sandbox' },
      T0,
    );
    await service.registerPushToken(
      FLEET,
      'd-studio',
      { kind: 'alert', token: MAC_TOKEN, runId: null, environment: 'sandbox' },
      T0,
    );

    await service.unpair(FLEET, 'd-phone');

    const held = await store.listPushTokens(FLEET, {});
    expect(held.map((h) => h.deviceId)).toEqual(['d-studio']);
  });

  /**
   * The prune path, which is acceptance A1's storage half.
   *
   * Unscoped by fleet on purpose — APNs hands back a token, not a tenant, and
   * requiring the sender to remember which device it was pushing to at prune
   * time is exactly the bookkeeping that goes wrong.
   */
  it('prunes a dead token wherever it is, without needing a fleet', async () => {
    const { store } = await build([PHONE, { ...MAC, fleetId: OTHER_FLEET }]);
    const token: DevicePushToken = {
      kind: 'alert',
      token: PHONE_TOKEN,
      runId: null,
      environment: 'sandbox',
      registeredAt: T0,
    };
    await store.registerPushToken(FLEET, 'd-phone', token);
    await store.registerPushToken(OTHER_FLEET, 'd-studio', token);

    expect(await store.pruneDeadPushToken(PHONE_TOKEN)).toBe(true);
    expect(await store.listPushTokens(FLEET, {})).toHaveLength(0);
    expect(await store.listPushTokens(OTHER_FLEET, {})).toHaveLength(0);

    // And says so when there was nothing to prune, rather than reporting a
    // removal that did not happen.
    expect(await store.pruneDeadPushToken(PHONE_TOKEN)).toBe(false);
  });
});

describe('listing tokens', () => {
  async function seeded() {
    const built = await build([PHONE, MAC, device({ id: 'd-pad', name: 'iPad', kind: 'ipados' })]);
    await built.store.registerPushToken(FLEET, 'd-phone', {
      kind: 'alert',
      token: PHONE_TOKEN,
      runId: null,
      environment: 'sandbox',
      registeredAt: T0,
    });
    await built.store.registerPushToken(FLEET, 'd-phone', {
      kind: 'liveActivityUpdate',
      token: ACTIVITY_TOKEN,
      runId: 'run_1',
      environment: 'sandbox',
      registeredAt: T0,
    });
    await built.store.registerPushToken(FLEET, 'd-studio', {
      kind: 'alert',
      token: MAC_TOKEN,
      runId: null,
      environment: 'sandbox',
      registeredAt: T0,
    });
    return built;
  }

  it('filters by device', async () => {
    const { store } = await seeded();
    const held = await store.listPushTokens(FLEET, { deviceIds: ['d-studio'] });
    expect(held.map((h) => h.token.token)).toEqual([MAC_TOKEN]);
  });

  it('filters by kind', async () => {
    const { store } = await seeded();
    const held = await store.listPushTokens(FLEET, { kinds: ['alert'] });
    expect(held).toHaveLength(2);
    expect(held.every((h) => h.token.kind === 'alert')).toBe(true);
  });

  it('filters by run, which is how a Live Activity is addressed', async () => {
    const { store } = await seeded();
    const held = await store.listPushTokens(FLEET, {
      kinds: ['liveActivityUpdate'],
      runId: 'run_1',
    });
    expect(held).toEqual([
      { deviceId: 'd-phone', token: expect.objectContaining({ token: ACTIVITY_TOKEN }) },
    ]);
  });

  it('never returns another fleet"s tokens', async () => {
    const { store } = await seeded();
    expect(await store.listPushTokens(OTHER_FLEET, {})).toHaveLength(0);
  });

  it('treats a device that has never registered as empty rather than undefined', async () => {
    const { store } = await build([PHONE]);
    expect(await store.listPushTokens(FLEET, {})).toEqual([]);
  });
});
