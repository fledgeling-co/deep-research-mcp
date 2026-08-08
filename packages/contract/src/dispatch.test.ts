import { describe, expect, it } from 'vitest';
import { CLOUD_TARGET_ID, decideDispatch } from './dispatch';
import { type CloudEntry, type Device, formatDeviceDetail } from './device';

const T0 = 1_754_640_000_000;
const detail = (d: Device) => formatDeviceDetail(d, T0, 'full');

const mac = (over: Partial<Device> = {}): Device => ({
  id: 'studio',
  kind: 'mac',
  name: 'Studio Mac',
  lastSeenAt: T0 - 4_000,
  pairedAt: Date.UTC(2026, 7, 2),
  keyCount: 4,
  signedInRunners: 4,
  runningCount: 0,
  isSelf: false,
  ...over,
});

const subscribedCloud: CloudEntry = {
  available: true,
  unavailableReason: null,
  costBand: { lowUsd: 1, highUsd: 3 },
};

describe('A4 — the target went offline between listing and dispatch', () => {
  const studio = mac({ id: 'studio', name: 'Studio Mac', lastSeenAt: T0 - 14_000 });
  const loft = mac({ id: 'loft', name: 'Loft MacBook Pro', signedInRunners: 3, lastSeenAt: T0 - 3_000 });
  const mini = mac({ id: 'mini', name: 'Mac mini (office)', lastSeenAt: T0 - 3 * 24 * 3_600_000 });

  it('dispatches while the target is still answering', () => {
    const d = decideDispatch({
      targetId: 'studio',
      devices: [studio, loft, mini],
      cloud: subscribedCloud,
      now: T0,
      detail,
    });
    expect(d).toEqual({ ok: true, targetId: 'studio', targetName: 'Studio Mac' });
  });

  it('refuses once the target has gone quiet, and says which machine and when', () => {
    const now = T0 + 60_000; // studio's last beat is now well outside the window
    const d = decideDispatch({
      targetId: 'studio',
      devices: [studio, loft, mini],
      cloud: subscribedCloud,
      now,
      detail,
    });
    expect(d.ok).toBe(false);
    if (d.ok) throw new Error('unreachable');
    expect(d.reason).toBe('target-unreachable');
    expect(d.targetName).toBe('Studio Mac');
    expect(d.lastHeartbeatAt).toBe(studio.lastSeenAt);
    expect(d.attemptedAt).toBe(now);
    expect(d.charged).toBe(false);
    expect(d.message).toContain('Studio Mac stopped answering');
    expect(d.message).toContain('nothing has been charged');
  });

  it('offers the reachable alternatives as rows, most recently heard from first', () => {
    const now = T0 + 60_000;
    const stale = mac({ id: 'stale', name: 'Older Mac', lastSeenAt: now - 40_000 });
    const fresh = mac({ id: 'fresh', name: 'Fresher Mac', lastSeenAt: now - 2_000 });
    const d = decideDispatch({
      targetId: 'studio',
      devices: [studio, stale, fresh],
      cloud: subscribedCloud,
      now,
      detail,
    });
    if (d.ok) throw new Error('unreachable');
    expect(d.alternatives.slice(0, 2).map((a) => a.id)).toEqual(['fresh', 'stale']);
  });

  it('keeps the unreachable machine in the list, marked, rather than dropping it', () => {
    // "dropping it would leave a user wondering whether the Mac mini had been
    // forgotten or was simply not offered."
    const now = T0 + 60_000;
    const d = decideDispatch({
      targetId: 'studio',
      devices: [studio, loft, mini],
      cloud: subscribedCloud,
      now,
      detail,
    });
    if (d.ok) throw new Error('unreachable');
    const miniRow = d.alternatives.find((a) => a.id === 'mini');
    expect(miniRow).toBeDefined();
    expect(miniRow?.available).toBe(false);
    expect(miniRow?.detail).toContain('last seen 3 days ago');
    // ...and it sorts last, after the usable options.
    expect(d.alternatives.at(-1)?.id).toBe('mini');
  });

  it('never offers the refused target back as an alternative', () => {
    const now = T0 + 60_000;
    const d = decideDispatch({
      targetId: 'studio',
      devices: [studio, loft],
      cloud: subscribedCloud,
      now,
      detail,
    });
    if (d.ok) throw new Error('unreachable');
    expect(d.alternatives.map((a) => a.id)).not.toContain('studio');
  });

  it('carries a cost BAND on the cloud alternative, never a quote', () => {
    const now = T0 + 60_000;
    const d = decideDispatch({
      targetId: 'studio',
      devices: [studio, loft],
      cloud: subscribedCloud,
      now,
      detail,
    });
    if (d.ok) throw new Error('unreachable');
    const cloudRow = d.alternatives.find((a) => a.kind === 'cloud');
    expect(cloudRow?.detail).toBe('subscription · always on · ~$1–3 for this run');
  });

  it('shows cloud disabled with its reason rather than hiding it', () => {
    // DESIGN.md §7: an unavailable option stays visible and disabled with the
    // reason stated, because the reason is the actionable part.
    const now = T0 + 60_000;
    const d = decideDispatch({
      targetId: 'studio',
      devices: [studio, loft],
      cloud: { available: false, unavailableReason: 'no subscription', costBand: { lowUsd: 1, highUsd: 3 } },
      now,
      detail,
    });
    if (d.ok) throw new Error('unreachable');
    const cloudRow = d.alternatives.find((a) => a.kind === 'cloud');
    expect(cloudRow?.available).toBe(false);
    expect(cloudRow?.detail).toBe('no subscription');
  });
});

describe('the other refusals', () => {
  it('refuses an id that is no longer in the fleet', () => {
    const d = decideDispatch({
      targetId: 'unpaired',
      devices: [mac()],
      cloud: subscribedCloud,
      now: T0,
      detail,
    });
    expect(d).toMatchObject({ ok: false, reason: 'target-unknown', targetName: null, charged: false });
  });

  it('refuses a phone, which dispatches runs rather than executing them', () => {
    const phone = mac({ id: 'phone', kind: 'ios', name: 'iPhone (Luke)' });
    const d = decideDispatch({
      targetId: 'phone',
      devices: [phone, mac()],
      cloud: subscribedCloud,
      now: T0,
      detail,
    });
    expect(d).toMatchObject({ ok: false, reason: 'target-cannot-accept-work' });
    if (d.ok) throw new Error('unreachable');
    expect(d.message).toContain('does not execute them');
  });

  it('never offers a phone as an alternative', () => {
    const phone = mac({ id: 'phone', kind: 'ios', name: 'iPhone (Luke)' });
    const d = decideDispatch({
      targetId: 'gone',
      devices: [phone],
      cloud: subscribedCloud,
      now: T0,
      detail,
    });
    if (d.ok) throw new Error('unreachable');
    expect(d.alternatives.map((a) => a.id)).toEqual([CLOUD_TARGET_ID]);
  });

  it('accepts cloud for a subscriber and refuses it with a reason otherwise', () => {
    expect(
      decideDispatch({
        targetId: CLOUD_TARGET_ID,
        devices: [],
        cloud: subscribedCloud,
        now: T0,
        detail,
      }),
    ).toEqual({ ok: true, targetId: CLOUD_TARGET_ID, targetName: 'Cloud' });

    const refused = decideDispatch({
      targetId: CLOUD_TARGET_ID,
      devices: [mac()],
      cloud: {
        available: false,
        unavailableReason: 'Cloud runs need a subscription.',
        costBand: { lowUsd: 1, highUsd: 3 },
      },
      now: T0,
      detail,
    });
    expect(refused).toMatchObject({ ok: false, reason: 'cloud-unavailable', charged: false });
    if (refused.ok) throw new Error('unreachable');
    expect(refused.message).toBe('Cloud runs need a subscription.');
    // The Macs are still offered.
    expect(refused.alternatives.map((a) => a.id)).toContain('studio');
  });
});
