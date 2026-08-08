import {
  CLOUD_TARGET_ID,
  HEARTBEAT_INTERVAL_MS,
  REACHABLE_WINDOW_MS,
  formatDeviceDetail,
  formatFleetSummary,
  isReachable,
} from '@dossier/contract';
import { MemoryDeviceStore } from '../persistence/memory.stores';
import type { CloudEntitlement, DeviceDoc, Entitlements } from '../pairing/ports';
import { CLOUD_COST_BAND, DevicesService } from './devices.service';

const T0 = Date.UTC(2026, 7, 8, 14, 32, 6);
const FLEET = 'flt_test';

class StubEntitlements implements Entitlements {
  constructor(private readonly entitlement: CloudEntitlement) {}
  forFleet(): Promise<CloudEntitlement> {
    return Promise.resolve(this.entitlement);
  }
}

function device(overrides: Partial<DeviceDoc> & Pick<DeviceDoc, 'id' | 'name'>): DeviceDoc {
  return {
    fleetId: FLEET,
    kind: 'mac',
    credentialHmac: `hmac-${overrides.id}`,
    pairedAt: T0 - 86_400_000,
    lastSeenAt: T0 - 3_000,
    keyCount: 4,
    signedInRunners: 3,
    runningCount: 0,
    ...overrides,
  };
}

async function build(docs: DeviceDoc[], subscribed = false) {
  const store = new MemoryDeviceStore();
  for (const doc of docs) await store.insert(doc);
  const entitlements = new StubEntitlements(
    subscribed
      ? { available: true, unavailableReason: null }
      : { available: false, unavailableReason: 'Cloud runs need a subscription. Your own Macs stay free.' },
  );
  return { store, service: new DevicesService(store, entitlements) };
}

/** The four machines the web `/devices` mock draws. */
const MOCK_FLEET = [
  device({ id: 'd-studio', name: 'Studio Mac', runningCount: 2, keyCount: 4, signedInRunners: 4, lastSeenAt: T0 - 4_000 }),
  device({ id: 'd-loft', name: 'Loft MacBook Pro', lastSeenAt: T0 - 3_000 }),
  device({ id: 'd-mini', name: 'Mac mini (office)', lastSeenAt: T0 - 3 * 86_400_000 }),
  device({
    id: 'd-phone',
    name: 'iPhone (Luke)',
    kind: 'ios',
    keyCount: 0,
    signedInRunners: 0,
    lastSeenAt: T0 - 1_000,
    pairedAt: Date.UTC(2026, 7, 2, 9, 0, 0),
  }),
];

describe('A3 — an unreachable machine is listed and dimmed, never dropped', () => {
  it('keeps a machine last seen three days ago in the fleet', async () => {
    const { service } = await build(MOCK_FLEET);
    const fleet = await service.fleetFor(FLEET, 'd-phone', T0);

    expect(fleet.devices.map((d) => d.name).sort()).toEqual([
      'Loft MacBook Pro',
      'Mac mini (office)',
      'Studio Mac',
      'iPhone (Luke)',
    ]);
    const mini = fleet.devices.find((d) => d.name === 'Mac mini (office)');
    expect(mini).toBeDefined();
    expect(isReachable(mini?.lastSeenAt ?? null, fleet.now)).toBe(false);
  });

  it('reports the header count the mock prints', async () => {
    const { service } = await build(MOCK_FLEET);
    const fleet = await service.fleetFor(FLEET, null, T0);
    // `4 paired · 2 can take work` — the phone cannot take work and the mini is asleep.
    expect(formatFleetSummary(fleet)).toBe('4 paired · 2 can take work');
  });

  it('renders the unreachable row with its evidence, not a blank', async () => {
    const { service } = await build(MOCK_FLEET);
    const fleet = await service.fleetFor(FLEET, null, T0);
    const mini = fleet.devices.find((d) => d.name === 'Mac mini (office)');
    expect(mini && formatDeviceDetail(mini, fleet.now, 'full')).toBe('unreachable · last seen 3 days ago');
  });

  it('turns unreachable exactly three missed heartbeats after the last one', async () => {
    const { service } = await build([device({ id: 'd1', name: 'Studio Mac', lastSeenAt: T0 })]);

    const stillOk = await service.fleetFor(FLEET, null, T0 + REACHABLE_WINDOW_MS);
    const gone = await service.fleetFor(FLEET, null, T0 + REACHABLE_WINDOW_MS + 1);

    expect(isReachable(stillOk.devices[0]?.lastSeenAt ?? null, stillOk.now)).toBe(true);
    expect(isReachable(gone.devices[0]?.lastSeenAt ?? null, gone.now)).toBe(false);
    expect(REACHABLE_WINDOW_MS).toBe(3 * HEARTBEAT_INTERVAL_MS);
  });

  it('states why cloud cannot take work rather than leaving the row blank', async () => {
    const { service } = await build(MOCK_FLEET);
    const fleet = await service.fleetFor(FLEET, null, T0);
    expect(fleet.cloud.available).toBe(false);
    expect(fleet.cloud.unavailableReason).toContain('subscription');
    // A band, never a quote.
    expect(fleet.cloud.costBand).toEqual(CLOUD_COST_BAND);
  });
});

describe('A2 — a rename reaches every client with no re-pair', () => {
  it('is one write, and every subsequent read returns the new name', async () => {
    const { service } = await build(MOCK_FLEET);

    const renamed = await service.rename(FLEET, 'd-studio', 'Studio Mac — upstairs');
    expect(renamed?.name).toBe('Studio Mac — upstairs');

    // "Every paired client" is every reader of the registry; the phone's next
    // fleet read is a plain read with nothing client-specific about it.
    const asPhone = await service.fleetFor(FLEET, 'd-phone', T0 + 12_000);
    expect(asPhone.devices.find((d) => d.id === 'd-studio')?.name).toBe('Studio Mac — upstairs');
  });

  it('touches no pairing state — the credential and the pairing date are untouched', async () => {
    const { service, store } = await build(MOCK_FLEET);
    const before = await store.findById(FLEET, 'd-studio');
    await service.rename(FLEET, 'd-studio', 'Studio Mac — upstairs');
    const after = await store.findById(FLEET, 'd-studio');

    expect(after?.credentialHmac).toBe(before?.credentialHmac);
    expect(after?.pairedAt).toBe(before?.pairedAt);
    expect(after?.lastSeenAt).toBe(before?.lastSeenAt);
  });

  it('renames a machine that is asleep', async () => {
    // "The name is ours, not the machine's, so it does not need the machine to
    // be awake" — the mock keeps the Rename button on the dimmed row.
    const { service } = await build(MOCK_FLEET);
    const renamed = await service.rename(FLEET, 'd-mini', 'Mac mini (studio)');
    expect(renamed?.name).toBe('Mac mini (studio)');
  });

  it('will not rename a machine in another fleet', async () => {
    const { service } = await build(MOCK_FLEET);
    expect(await service.rename('flt_other', 'd-studio', 'Mine now')).toBeNull();
  });
});

describe('unpair and heartbeat', () => {
  it('removes the device, and with it the credential that authenticated it', async () => {
    const { service, store } = await build(MOCK_FLEET);
    expect(await service.unpair(FLEET, 'd-phone')).toBe(true);
    expect(await store.findByCredentialHmac('hmac-d-phone')).toBeNull();
  });

  it('will not unpair across fleets', async () => {
    const { service } = await build(MOCK_FLEET);
    expect(await service.unpair('flt_other', 'd-studio')).toBe(false);
  });

  it('brings a machine back on its own when it wakes — there is nothing to re-pair', async () => {
    const { service } = await build(MOCK_FLEET);
    const before = await service.fleetFor(FLEET, null, T0);
    expect(isReachable(before.devices.find((d) => d.id === 'd-mini')?.lastSeenAt ?? null, T0)).toBe(false);

    await service.heartbeat(FLEET, 'd-mini', { keyCount: 4, signedInRunners: 2, runningCount: 0 }, T0 + 1_000);

    const after = await service.fleetFor(FLEET, null, T0 + 1_000);
    expect(isReachable(after.devices.find((d) => d.id === 'd-mini')?.lastSeenAt ?? null, T0 + 1_000)).toBe(true);
  });
});

describe('A4 — the target went offline between listing and dispatch', () => {
  /** Reachable at listing time; three days quiet by dispatch time. */
  const sleeping = [
    device({ id: 'd-studio', name: 'Studio Mac', lastSeenAt: T0 - 14_000 - REACHABLE_WINDOW_MS }),
    device({ id: 'd-loft', name: 'Loft MacBook Pro', lastSeenAt: T0 - 3_000 }),
    device({ id: 'd-mini', name: 'Mac mini (office)', lastSeenAt: T0 - 3 * 86_400_000 }),
    device({ id: 'd-phone', name: 'iPhone (Luke)', kind: 'ios', lastSeenAt: T0 - 1_000 }),
  ];

  it('refuses with the reason, the evidence, and charged:false', async () => {
    const { service } = await build(sleeping);
    const decision = await service.preflight(FLEET, 'd-studio', T0);

    expect(decision.ok).toBe(false);
    if (decision.ok) throw new Error('expected a refusal');
    expect(decision.reason).toBe('target-unreachable');
    expect(decision.targetName).toBe('Studio Mac');
    expect(decision.lastHeartbeatAt).toBe(T0 - 14_000 - REACHABLE_WINDOW_MS);
    expect(decision.attemptedAt).toBe(T0);
    expect(decision.charged).toBe(false);
    expect(decision.message).toContain('nothing has been charged');
  });

  it('offers the machines that CAN take the job, as rows', async () => {
    const { service } = await build(sleeping);
    const decision = await service.preflight(FLEET, 'd-studio', T0);
    if (decision.ok) throw new Error('expected a refusal');

    const available = decision.alternatives.filter((a) => a.available);
    expect(available.map((a) => a.name)).toEqual(['Loft MacBook Pro']);
    expect(available[0]?.detail).toBe('4 keys · 3 CLIs signed in · idle · answered 3s ago');
  });

  it('lists the unreachable machine too, marked as unable to take work', async () => {
    // Dropping it "would leave a user wondering whether the Mac mini had been
    // forgotten or was simply not offered".
    const { service } = await build(sleeping);
    const decision = await service.preflight(FLEET, 'd-studio', T0);
    if (decision.ok) throw new Error('expected a refusal');

    const mini = decision.alternatives.find((a) => a.name === 'Mac mini (office)');
    expect(mini).toBeDefined();
    expect(mini?.available).toBe(false);
    expect(mini?.detail).toContain('last seen 3 days ago');
  });

  it('never offers a phone as somewhere to run a job', async () => {
    const { service } = await build(sleeping);
    const decision = await service.preflight(FLEET, 'd-studio', T0);
    if (decision.ok) throw new Error('expected a refusal');
    expect(decision.alternatives.map((a) => a.name)).not.toContain('iPhone (Luke)');
  });

  it('carries a cost BAND on the cloud alternative, never a quote', async () => {
    const { service } = await build(sleeping, true);
    const decision = await service.preflight(FLEET, 'd-studio', T0);
    if (decision.ok) throw new Error('expected a refusal');

    const cloud = decision.alternatives.find((a) => a.id === CLOUD_TARGET_ID);
    expect(cloud?.available).toBe(true);
    expect(cloud?.detail).toBe('subscription · always on · ~$1–3 for this run');
  });

  it('states why cloud is not an option when there is no subscription', async () => {
    const { service } = await build(sleeping, false);
    const decision = await service.preflight(FLEET, 'd-studio', T0);
    if (decision.ok) throw new Error('expected a refusal');

    const cloud = decision.alternatives.find((a) => a.id === CLOUD_TARGET_ID);
    expect(cloud?.available).toBe(false);
    expect(cloud?.detail).toContain('subscription');
  });

  it('re-reads at dispatch time rather than trusting the listing', async () => {
    const { service } = await build([device({ id: 'd-studio', name: 'Studio Mac', lastSeenAt: T0 })]);

    // Reachable when listed…
    expect((await service.preflight(FLEET, 'd-studio', T0)).ok).toBe(true);
    // …and not one window later, with no state change other than the clock.
    expect((await service.preflight(FLEET, 'd-studio', T0 + REACHABLE_WINDOW_MS + 1)).ok).toBe(false);
  });

  it('refuses a target that has been unpaired since the listing', async () => {
    const { service } = await build(sleeping);
    await service.unpair(FLEET, 'd-loft');
    const decision = await service.preflight(FLEET, 'd-loft', T0);
    expect(decision).toMatchObject({ ok: false, reason: 'target-unknown', charged: false });
  });

  it('refuses to run a job on a phone, and says what a phone does instead', async () => {
    const { service } = await build(sleeping);
    const decision = await service.preflight(FLEET, 'd-phone', T0);
    if (decision.ok) throw new Error('expected a refusal');
    expect(decision.reason).toBe('target-cannot-accept-work');
    expect(decision.message).toContain('does not execute');
  });

  it('accepts a reachable target', async () => {
    const { service } = await build(sleeping);
    expect(await service.preflight(FLEET, 'd-loft', T0)).toEqual({
      ok: true,
      targetId: 'd-loft',
      targetName: 'Loft MacBook Pro',
    });
  });
});
