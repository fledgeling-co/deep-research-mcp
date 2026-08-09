import type { DeviceKind, DevicePushToken, PushTokenKind } from '@dossier/contract';
import type {
  DeviceDoc,
  DeviceStore,
  PairingCodeDoc,
  PairingCodeStore,
} from '../pairing/ports';

/**
 * One suite, two adapters — pairing codes and devices.
 *
 * `pairing/ports.ts` names the correctness in its own words: **"two phones
 * racing one code, one wins"**. That is not a shape guarantee. It lives in
 * `consumedAt: null` being part of the update FILTER rather than a check
 * performed first, and no amount of care in the service can close the window
 * from outside the database. It is raced here.
 *
 * Two more that read like details and are not:
 *
 * - **`listByFleet` has no reachability filter, and must never grow one.** A3 is
 *   that an unreachable machine is listed and dimmed, never dropped — a device
 *   that vanishes from the list is a device nobody can unpair.
 * - **A re-registered push token replaces rather than accumulates**, and the cap
 *   evicts from the front so the newest token is the last to go. `$addToSet`
 *   compares whole sub-documents, so a token returning with a refreshed
 *   `registeredAt` would be stored twice.
 */

export type PairingHarness = {
  fresh: () => Promise<{ codes: PairingCodeStore; devices: DeviceStore }>;
};

const FLEET = 'fleet-a';
const OTHER_FLEET = 'fleet-b';
const NOW = 1_700_000_000_000;

export function makeCode(overrides: Partial<PairingCodeDoc> = {}): PairingCodeDoc {
  return {
    codeId: 'code_1',
    codeHmac: 'hmac_1',
    fleetId: FLEET,
    transport: 'cloud',
    lanHost: null,
    issuedAt: NOW,
    expiresAt: NOW + 600_000,
    consumedAt: null,
    ...overrides,
  };
}

export function makeDevice(overrides: Partial<DeviceDoc> = {}): DeviceDoc {
  return {
    id: 'device_1',
    fleetId: FLEET,
    kind: 'mac' as DeviceKind,
    name: 'Studio Mac',
    credentialHmac: 'cred_1',
    pairedAt: NOW,
    lastSeenAt: null,
    keyCount: 0,
    signedInRunners: 0,
    runningCount: 0,
    ...overrides,
  };
}

function makeToken(overrides: Partial<DevicePushToken> = {}): DevicePushToken {
  return {
    token: 'tok_1',
    kind: 'apns' as PushTokenKind,
    registeredAt: NOW,
    runId: null,
    ...overrides,
  } as DevicePushToken;
}

export function describePairingStoreContract(label: string, harness: PairingHarness): void {
  describe(`PairingCodeStore contract — ${label}`, () => {
    let store: PairingCodeStore;

    beforeEach(async () => {
      store = (await harness.fresh()).codes;
    });

    it('returns null for a code that was never issued', async () => {
      expect(await store.findByCodeId(FLEET, 'code_1')).toBeNull();
      expect(await store.findByHmac('hmac_1')).toBeNull();
    });

    it('round-trips a code, with the expiry as epoch millis', async () => {
      await store.insert(makeCode());
      const found = await store.findByHmac('hmac_1');
      expect(found?.codeId).toBe('code_1');
      expect(found?.expiresAt).toBe(NOW + 600_000);
      expect(typeof found?.expiresAt).toBe('number');
      expect(found?.consumedAt).toBeNull();
    });

    it('returns the code and nothing of the database it came from', async () => {
      await store.insert(makeCode());
      const found = await store.findByHmac('hmac_1');
      expect(Object.keys(found ?? {})).not.toContain('_id');
      expect(Object.keys(found ?? {})).not.toContain('__v');
    });

    it('scopes the issuer’s own lookup to the fleet', async () => {
      await store.insert(makeCode());
      expect(await store.findByCodeId(OTHER_FLEET, 'code_1')).toBeNull();
    });

    it('claims an unconsumed code', async () => {
      await store.insert(makeCode());
      const claimed = await store.claim('hmac_1', NOW + 10);
      expect(claimed?.consumedAt).toBe(NOW + 10);
    });

    it('refuses to claim a code twice', async () => {
      await store.insert(makeCode());
      await store.claim('hmac_1', NOW + 10);
      expect(await store.claim('hmac_1', NOW + 20)).toBeNull();
      expect((await store.findByHmac('hmac_1'))?.consumedAt).toBe(NOW + 10);
    });

    /** The port's own sentence: two phones racing one code, one wins. */
    it('lets exactly one of several concurrent claims win', async () => {
      await store.insert(makeCode());
      const results = await Promise.all(
        Array.from({ length: 6 }, (_unused, index) => store.claim('hmac_1', NOW + index)),
      );
      expect(results.filter((row) => row !== null)).toHaveLength(1);
    });

    it('counts live codes, excluding consumed and expired ones', async () => {
      await store.insert(makeCode({ codeId: 'live', codeHmac: 'h_live' }));
      await store.insert(
        makeCode({ codeId: 'gone', codeHmac: 'h_gone', consumedAt: NOW + 1 }),
      );
      await store.insert(
        makeCode({ codeId: 'old', codeHmac: 'h_old', expiresAt: NOW - 1 }),
      );
      expect(await store.countLive(FLEET, NOW)).toBe(1);
    });

    it('counts live codes per fleet', async () => {
      await store.insert(makeCode());
      expect(await store.countLive(OTHER_FLEET, NOW)).toBe(0);
    });
  });

  describe(`DeviceStore contract — ${label}`, () => {
    let store: DeviceStore;

    beforeEach(async () => {
      store = (await harness.fresh()).devices;
    });

    it('returns null for a device that was never paired', async () => {
      expect(await store.findById(FLEET, 'device_1')).toBeNull();
    });

    it('round-trips a device', async () => {
      await store.insert(makeDevice());
      const found = await store.findById(FLEET, 'device_1');
      expect(found?.name).toBe('Studio Mac');
      expect(found?.kind).toBe('mac');
      expect(found?.lastSeenAt).toBeNull();
    });

    it('returns the device and nothing of the database it came from', async () => {
      await store.insert(makeDevice());
      const found = await store.findById(FLEET, 'device_1');
      expect(Object.keys(found ?? {})).not.toContain('_id');
      expect(Object.keys(found ?? {})).not.toContain('__v');
    });

    it('finds a device by its credential', async () => {
      await store.insert(makeDevice());
      expect((await store.findByCredentialHmac('cred_1'))?.id).toBe('device_1');
      expect(await store.findByCredentialHmac('nope')).toBeNull();
    });

    /** A3: an unreachable machine is listed and dimmed, never dropped. */
    it('lists every device oldest-paired first, including unseen ones', async () => {
      await store.insert(makeDevice({ id: 'b', credentialHmac: 'c_b', pairedAt: NOW + 2 }));
      await store.insert(makeDevice({ id: 'a', credentialHmac: 'c_a', pairedAt: NOW + 1 }));
      await store.insert(
        makeDevice({ id: 'stale', credentialHmac: 'c_s', pairedAt: NOW + 3, lastSeenAt: null }),
      );
      expect((await store.listByFleet(FLEET)).map((row) => row.id)).toEqual(['a', 'b', 'stale']);
    });

    it('scopes every read to the fleet rather than trusting the caller', async () => {
      await store.insert(makeDevice());
      expect(await store.findById(OTHER_FLEET, 'device_1')).toBeNull();
      expect(await store.listByFleet(OTHER_FLEET)).toEqual([]);
      expect(await store.countByFleet(OTHER_FLEET)).toBe(0);
    });

    it('renames a device', async () => {
      await store.insert(makeDevice());
      expect((await store.rename(FLEET, 'device_1', 'Loft Mac'))?.name).toBe('Loft Mac');
      expect(await store.rename(FLEET, 'nope', 'x')).toBeNull();
    });

    it('applies a heartbeat patch', async () => {
      await store.insert(makeDevice());
      const beat = await store.heartbeat(FLEET, 'device_1', {
        lastSeenAt: NOW + 60,
        keyCount: 3,
        signedInRunners: 2,
        runningCount: 1,
      });
      expect(beat?.lastSeenAt).toBe(NOW + 60);
      expect(beat?.keyCount).toBe(3);
      expect(
        await store.heartbeat(OTHER_FLEET, 'device_1', {
          lastSeenAt: 1,
          keyCount: 0,
          signedInRunners: 0,
          runningCount: 0,
        }),
      ).toBeNull();
    });

    it('removes a device, and reports whether there was one', async () => {
      await store.insert(makeDevice());
      expect(await store.remove(FLEET, 'device_1')).toBe(true);
      expect(await store.remove(FLEET, 'device_1')).toBe(false);
      expect(await store.countByFleet(FLEET)).toBe(0);
    });

    it('registers a push token and reports how many the device holds', async () => {
      await store.insert(makeDevice());
      expect(await store.registerPushToken(FLEET, 'device_1', makeToken())).toBe(1);
      expect(await store.registerPushToken(FLEET, 'nope', makeToken())).toBeNull();
    });

    /**
     * The same token returning with a refreshed `registeredAt` replaces rather
     * than accumulates — which is why the adapter pulls before it pushes
     * instead of using `$addToSet`.
     */
    it('replaces a re-registered token rather than storing it twice', async () => {
      await store.insert(makeDevice());
      await store.registerPushToken(FLEET, 'device_1', makeToken());
      const count = await store.registerPushToken(
        FLEET,
        'device_1',
        makeToken({ registeredAt: NOW + 500, runId: 'run_9' }),
      );
      expect(count).toBe(1);
      const tokens = await store.listPushTokens(FLEET, {});
      expect(tokens).toHaveLength(1);
      expect(tokens[0]?.token.runId).toBe('run_9');
    });

    it('lists push tokens, filtered by run', async () => {
      await store.insert(makeDevice());
      await store.registerPushToken(FLEET, 'device_1', makeToken({ token: 't1', runId: 'r1' }));
      await store.registerPushToken(FLEET, 'device_1', makeToken({ token: 't2', runId: 'r2' }));
      expect(await store.listPushTokens(FLEET, { runId: 'r1' })).toHaveLength(1);
      expect(await store.listPushTokens(FLEET, {})).toHaveLength(2);
      expect(await store.listPushTokens(OTHER_FLEET, {})).toEqual([]);
    });

    it('revokes a push token', async () => {
      await store.insert(makeDevice());
      await store.registerPushToken(FLEET, 'device_1', makeToken());
      expect(await store.revokePushToken(FLEET, 'device_1', 'tok_1')).toBe(true);
      expect(await store.revokePushToken(FLEET, 'device_1', 'tok_1')).toBe(false);
      expect(await store.listPushTokens(FLEET, {})).toEqual([]);
    });

    /** Unpairing revokes: the tokens live on the device document. */
    it('takes a device’s push tokens with it when it is removed', async () => {
      await store.insert(makeDevice());
      await store.registerPushToken(FLEET, 'device_1', makeToken());
      await store.remove(FLEET, 'device_1');
      expect(await store.listPushTokens(FLEET, {})).toEqual([]);
    });

    it('prunes a dead token wherever it is, unscoped by fleet', async () => {
      await store.insert(makeDevice());
      await store.registerPushToken(FLEET, 'device_1', makeToken());
      expect(await store.pruneDeadPushToken('tok_1')).toBe(true);
      expect(await store.pruneDeadPushToken('tok_1')).toBe(false);
    });
  });
}
