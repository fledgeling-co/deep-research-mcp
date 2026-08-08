/**
 * The dispatch guard.
 *
 * CP §6.14: re-check entity state at process time, not enqueue time. The fleet
 * list is a snapshot; between the user reading it and the job being accepted the
 * machine may have slept. The brief's fourth acceptance criterion is exactly
 * that window, and it requires the refusal to state a reason AND offer the
 * reachable alternatives — "the alternatives are rows you can act on, not a
 * sentence telling you to go and look" (mock caption).
 */

import { type CloudEntry, type Device, capabilitiesFor, formatCostBand } from './device';
import { isReachable } from './policy';

/** `cloud` is a literal target id; anything else is a device id. */
export const CLOUD_TARGET_ID = 'cloud';

export type DispatchAlternative =
  | {
      kind: 'device';
      id: string;
      name: string;
      /** False for a listed-but-unreachable machine, which is still shown. */
      available: boolean;
      detail: string;
    }
  | {
      kind: 'cloud';
      id: typeof CLOUD_TARGET_ID;
      name: 'Cloud';
      available: boolean;
      detail: string;
    };

export type DispatchRefusalReason =
  /** The target was reachable when listed and is not now — the criterion's case. */
  | 'target-unreachable'
  /** The target id names nothing in this fleet. */
  | 'target-unknown'
  /** A phone, an iPad or a browser tab cannot execute a run. */
  | 'target-cannot-accept-work'
  /** Cloud was chosen without an entitlement. */
  | 'cloud-unavailable';

export type DispatchDecision =
  | { ok: true; targetId: string; targetName: string }
  | {
      ok: false;
      reason: DispatchRefusalReason;
      targetId: string;
      /** Present when the target is a known device. */
      targetName: string | null;
      lastHeartbeatAt: number | null;
      attemptedAt: number;
      /** Always false. Nothing has started, so nothing has been charged. */
      charged: false;
      /** A stated sentence, never a bare code. */
      message: string;
      alternatives: DispatchAlternative[];
    };

function alternativesFor(input: {
  devices: Device[];
  cloud: CloudEntry;
  excludeDeviceId: string | null;
  now: number;
  detail: (device: Device) => string;
}): DispatchAlternative[] {
  const { devices, cloud, excludeDeviceId, now, detail } = input;

  const candidates = devices.filter(
    (d) => d.id !== excludeDeviceId && capabilitiesFor(d.kind).acceptsWork,
  );
  const reachable = candidates.filter((d) => isReachable(d.lastSeenAt, now));
  const unreachable = candidates.filter((d) => !isReachable(d.lastSeenAt, now));

  // Most recently heard from first: the machine that answered three seconds ago
  // is the one most likely to still be there when the retry lands.
  reachable.sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0));
  unreachable.sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0));

  const out: DispatchAlternative[] = reachable.map((d) => ({
    kind: 'device' as const,
    id: d.id,
    name: d.name,
    available: true,
    detail: detail(d),
  }));

  out.push({
    kind: 'cloud',
    id: CLOUD_TARGET_ID,
    name: 'Cloud',
    available: cloud.available,
    detail: cloud.available
      ? `subscription · always on · ${formatCostBand(cloud.costBand)} for this run`
      : (cloud.unavailableReason ?? 'no subscription'),
  });

  // Unreachable machines are listed last and marked, never dropped: omitting one
  // "would leave a user wondering whether the Mac mini had been forgotten or was
  // simply not offered".
  out.push(
    ...unreachable.map((d) => ({
      kind: 'device' as const,
      id: d.id,
      name: d.name,
      available: false,
      detail: detail(d),
    })),
  );

  return out;
}

export function decideDispatch(input: {
  targetId: string;
  devices: Device[];
  cloud: CloudEntry;
  now: number;
  /** Renders each alternative's mono line; injected so density stays per-surface. */
  detail: (device: Device) => string;
}): DispatchDecision {
  const { targetId, devices, cloud, now, detail } = input;
  const attemptedAt = now;

  if (targetId === CLOUD_TARGET_ID) {
    if (cloud.available) return { ok: true, targetId, targetName: 'Cloud' };
    return {
      ok: false,
      reason: 'cloud-unavailable',
      targetId,
      targetName: 'Cloud',
      lastHeartbeatAt: null,
      attemptedAt,
      charged: false,
      message: cloud.unavailableReason ?? 'Cloud runs need a subscription.',
      alternatives: alternativesFor({ devices, cloud, excludeDeviceId: null, now, detail }),
    };
  }

  const target = devices.find((d) => d.id === targetId) ?? null;
  const alternatives = alternativesFor({
    devices,
    cloud,
    excludeDeviceId: targetId,
    now,
    detail,
  });

  if (target === null) {
    return {
      ok: false,
      reason: 'target-unknown',
      targetId,
      targetName: null,
      lastHeartbeatAt: null,
      attemptedAt,
      charged: false,
      message: 'That machine is no longer in your fleet. Nothing has started.',
      alternatives,
    };
  }

  if (!capabilitiesFor(target.kind).acceptsWork) {
    return {
      ok: false,
      reason: 'target-cannot-accept-work',
      targetId,
      targetName: target.name,
      lastHeartbeatAt: target.lastSeenAt,
      attemptedAt,
      charged: false,
      message: `${target.name} dispatches runs, it does not execute them.`,
      alternatives,
    };
  }

  if (!isReachable(target.lastSeenAt, now)) {
    return {
      ok: false,
      reason: 'target-unreachable',
      targetId,
      targetName: target.name,
      lastHeartbeatAt: target.lastSeenAt,
      attemptedAt,
      charged: false,
      message: `${target.name} stopped answering before the job was accepted. Nothing has started and nothing has been charged.`,
      alternatives,
    };
  }

  return { ok: true, targetId, targetName: target.name };
}
