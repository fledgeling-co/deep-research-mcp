import { Inject, Injectable } from '@nestjs/common';
import {
  decideDispatch,
  formatDeviceDetail,
  isReachable,
  type ApnsEnvironment,
  type CloudEntry,
  type Device,
  type DevicePushToken,
  type DispatchDecision,
  type Fleet,
  type PushTokenKind,
} from '@dossier/contract';
import {
  DEVICE_STORE,
  ENTITLEMENTS,
  type DeviceDoc,
  type DeviceStore,
  type Entitlements,
} from '../pairing/ports';

/**
 * The cost band for a cloud run.
 *
 * `~$1–3` is the engine's own fast-tier band and is what every mock prints.
 * It is a BAND and stays one: DESIGN.md §7 forbids the UI hardening an estimate
 * into a quote, and the way that rule gets broken is a server sending a single
 * number and the client having nothing else to render.
 */
export const CLOUD_COST_BAND = { lowUsd: 1, highUsd: 3 } as const;

export type FleetView = Fleet;

@Injectable()
export class DevicesService {
  constructor(
    @Inject(DEVICE_STORE) private readonly devices: DeviceStore,
    @Inject(ENTITLEMENTS) private readonly entitlements: Entitlements,
  ) {}

  /**
   * The fleet, unfiltered.
   *
   * A3 is "an unreachable machine is listed and dimmed, never dropped", and the
   * enforcement point is here: this method has no reachability filter and must
   * not grow one. Reachability is reported per device and the surfaces dim on
   * it. The mock says why — "a fleet that silently drops a machine is how a
   * user concludes the product is broken".
   */
  async fleetFor(fleetId: string, selfDeviceId: string | null, now: number): Promise<FleetView> {
    const docs = await this.devices.listByFleet(fleetId);
    const entitlement = await this.entitlements.forFleet(fleetId);

    const cloud: CloudEntry = {
      available: entitlement.available,
      unavailableReason: entitlement.unavailableReason,
      costBand: { ...CLOUD_COST_BAND },
    };

    return {
      fleetId,
      devices: docs.map((doc) => toDevice(doc, selfDeviceId)),
      cloud,
      now,
    };
  }

  /**
   * Rename — one write to the registry, and nothing else.
   *
   * A2 is "a renamed Mac shows its new name on every paired client without a
   * re-pair". That is a claim about what rename does NOT touch: no credential,
   * no pairing record, no per-client state. Every client's next fleet read
   * returns the new name because there is only one name to read. The mock puts
   * it plainly: "the name is ours, not the machine's, so it does not need the
   * machine to be awake" — which is also why an unreachable device renames
   * normally rather than being rejected here.
   */
  async rename(fleetId: string, deviceId: string, name: string): Promise<Device | null> {
    const doc = await this.devices.rename(fleetId, deviceId, name);
    return doc === null ? null : toDevice(doc, null);
  }

  async unpair(fleetId: string, deviceId: string): Promise<boolean> {
    // Removing the record revokes the credential with it: authentication is a
    // lookup by credential hash against this collection, so there is no second
    // revocation list that could fall out of step.
    return this.devices.remove(fleetId, deviceId);
  }

  async heartbeat(
    fleetId: string,
    deviceId: string,
    beat: { keyCount: number; signedInRunners: number; runningCount: number },
    now: number,
  ): Promise<Device | null> {
    const doc = await this.devices.heartbeat(fleetId, deviceId, { lastSeenAt: now, ...beat });
    return doc === null ? null : toDevice(doc, deviceId);
  }

  /**
   * The dispatch guard (A4).
   *
   * CP §6.14: re-check entity state at process time, not enqueue time. The
   * reachability read here is deliberately a fresh one — the fleet the caller
   * listed from is a snapshot, and the whole criterion is about the window
   * between that snapshot and this call.
   *
   * The decision itself is the contract's pure function, so the LAN transport
   * on the Mac refuses identically. What this method adds is the fresh read and
   * the per-surface detail renderer.
   */
  async preflight(fleetId: string, targetId: string, now: number): Promise<DispatchDecision> {
    const docs = await this.devices.listByFleet(fleetId);
    const entitlement = await this.entitlements.forFleet(fleetId);
    const devices = docs.map((doc) => toDevice(doc, null));

    return decideDispatch({
      targetId,
      devices,
      cloud: {
        available: entitlement.available,
        unavailableReason: entitlement.unavailableReason,
        costBand: { ...CLOUD_COST_BAND },
      },
      now,
      // `full` density: the API answers every surface, and the alternatives in
      // the mock's refusal card carry the full line — "4 keys · 3 CLIs signed
      // in · idle · answered 3s ago". A narrower surface re-renders from the
      // device fields rather than being served a shorter string.
      detail: (device) => formatDeviceDetail(device, now, 'full'),
    });
  }

  /** `4 paired · 2 can take work` is derived client-side; this is its input. */
  async canTakeWorkCount(fleetId: string, now: number): Promise<number> {
    const docs = await this.devices.listByFleet(fleetId);
    return docs.filter((d) => d.kind === 'mac' && isReachable(d.lastSeenAt, now)).length;
  }

  // ── push registration (DOS-push-transport) ───────────────────────────────

  /**
   * Register a push token for ONE device — the caller's own.
   *
   * The caller's id comes from the credential and is never taken from the body:
   * a phone registering a token against a Mac's id would redirect that Mac's
   * notices to itself. This is the same rule `heartbeat` enforces and for a
   * closely related reason.
   *
   * Returns the resulting count, never the tokens. No read path on this service
   * returns a token.
   */
  async registerPushToken(
    fleetId: string,
    deviceId: string,
    input: { kind: PushTokenKind; token: string; runId: string | null; environment: ApnsEnvironment },
    now: number,
  ): Promise<{ tokens: number } | null> {
    const token: DevicePushToken = {
      kind: input.kind,
      token: input.token,
      // A run id on anything but a per-Activity token is meaningless, and
      // carrying one would make `listPushTokens({ runId })` return device tokens
      // that have nothing to do with that Activity.
      runId: input.kind === 'liveActivityUpdate' ? input.runId : null,
      environment: input.environment,
      registeredAt: now,
    };
    const count = await this.devices.registerPushToken(fleetId, deviceId, token);
    return count === null ? null : { tokens: count };
  }

  async revokePushToken(fleetId: string, deviceId: string, token: string): Promise<boolean> {
    return this.devices.revokePushToken(fleetId, deviceId, token);
  }
}

/** Storage shape -> wire shape. No raw document leaves a controller (CP §1). */
export function toDevice(doc: DeviceDoc, selfDeviceId: string | null): Device {
  return {
    id: doc.id,
    kind: doc.kind,
    name: doc.name,
    lastSeenAt: doc.lastSeenAt,
    pairedAt: doc.pairedAt,
    keyCount: doc.keyCount,
    signedInRunners: doc.signedInRunners,
    runningCount: doc.runningCount,
    isSelf: selfDeviceId !== null && doc.id === selfDeviceId,
  };
}
