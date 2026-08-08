/**
 * The device and fleet vocabulary.
 *
 * DESIGN.md §7 specifies one device row for every surface — "machine name, a
 * state dot, and mono detail — reachable, keyed, running n, or last seen" — and
 * the mocks draw it at three densities. The detail line is built here rather
 * than at three call sites, because three hand-written copies of a design
 * contract is how three surfaces come to disagree about the same machine.
 */

import { z } from 'zod';
import { MAX_DEVICE_NAME_LENGTH, isReachable } from './policy';

/**
 * A phone is not a lesser Mac; the web mock lists one as
 * `dispatches only · no keys held`. The asymmetry is the product's shape, so it
 * is modelled rather than papered over.
 */
export const DEVICE_KINDS = ['mac', 'ios', 'ipados', 'web'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export type DeviceCapabilities = {
  /** Can execute a research run. */
  acceptsWork: boolean;
  /** Holds provider API keys and the per-key budgets. */
  holdsKeys: boolean;
};

export function capabilitiesFor(kind: DeviceKind): DeviceCapabilities {
  switch (kind) {
    case 'mac':
      return { acceptsWork: true, holdsKeys: true };
    case 'ios':
    case 'ipados':
    case 'web':
      return { acceptsWork: false, holdsKeys: false };
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

// ── wire shapes ──────────────────────────────────────────────────────────────

/**
 * Every user-controlled string carries an explicit `.max()` (CP §1); a
 * `.min()`-only field is how a multi-megabyte record gets persisted.
 */
export const deviceNameSchema = z
  .string()
  .trim()
  .min(1, 'A device needs a name')
  .max(MAX_DEVICE_NAME_LENGTH);

export const deviceSchema = z.object({
  id: z.string().max(64),
  kind: z.enum(DEVICE_KINDS),
  name: deviceNameSchema,
  /** Epoch millis of the last heartbeat; null for a device that never beat. */
  lastSeenAt: z.number().int().nullable(),
  pairedAt: z.number().int(),
  /** Provider keys held. Zero for anything that is not a Mac. */
  keyCount: z.number().int().min(0).max(64),
  /** Runner CLIs signed in on that machine. */
  signedInRunners: z.number().int().min(0).max(64),
  /** Research runs currently executing there. */
  runningCount: z.number().int().min(0).max(999),
  /** True for the device reading the fleet — the mocks tag it `— this machine`. */
  isSelf: z.boolean(),
});

export type Device = z.infer<typeof deviceSchema>;

/** A cost band, never a quote (DESIGN.md §7). */
export const costBandSchema = z.object({
  lowUsd: z.number().min(0),
  highUsd: z.number().min(0),
});
export type CostBand = z.infer<typeof costBandSchema>;

/** `~$1–3`, with an en dash, exactly as every mock writes it. */
export function formatCostBand(band: CostBand): string {
  return `~$${band.lowUsd}–${band.highUsd}`;
}

/**
 * Cloud is derived from the account's entitlement, not a paired device: it is
 * never paired, never unpaired, and always reachable for a subscriber. It rides
 * in the fleet response because every client shows it as a dispatch target
 * beside the Macs.
 */
export const cloudEntrySchema = z.object({
  available: z.boolean(),
  /** Why it cannot take work, when it cannot. Stated, never blank. */
  unavailableReason: z.string().max(200).nullable(),
  costBand: costBandSchema,
});
export type CloudEntry = z.infer<typeof cloudEntrySchema>;

export const fleetSchema = z.object({
  fleetId: z.string().max(64),
  devices: z.array(deviceSchema).max(200),
  cloud: cloudEntrySchema,
  /** Server clock at read time. Clients render relative times against this. */
  now: z.number().int(),
});
export type Fleet = z.infer<typeof fleetSchema>;

// ── report ownership ─────────────────────────────────────────────────────────

/**
 * The id shape `apps/api` mints at redemption: `dev_` followed by 16 base64url
 * characters (12 random bytes).
 *
 * It lives here because two surfaces need to *recognise* an id rather than only
 * carry one, and one of them is a security check: `apps/web` embeds the id in
 * the Blob pathname that decides which device may register which artifact, and
 * embedding an unvalidated id in that pattern is a regex injection. A guard
 * written twice is a guard that drifts, so it is written once, beside the schema
 * whose `id` field it describes.
 *
 * `deviceSchema.id` deliberately stays `.max(64)` rather than adopting this
 * pattern: the pairing tests seed readable ids (`d1`, `loft`, `studio`) and
 * tightening the wire schema would fail them for saying what they mean.
 */
export const DEVICE_ID_PATTERN = /^dev_[A-Za-z0-9_-]{16}$/;

export function isDeviceId(value: string): boolean {
  return DEVICE_ID_PATTERN.test(value);
}

/**
 * The owner a published report is stored against (DOS-reports).
 *
 * ORCHESTRATOR.md § ARBITRATION: this package owns the device vocabulary,
 * because a device type living inside one app is a type every other surface
 * copies. `DOS-reports` first minted a second device id of its own — its own
 * spec named "two independent device tables" as the failure mode — and this
 * type is what closes that seam: a report's owner IS a paired device, described
 * in this package's own words.
 *
 * `.pick()` rather than a fresh `z.object`, so the id keeps `deviceSchema`'s
 * own type and constraints by construction. If the device id ever changes
 * shape, this changes with it and every consumer stops compiling — which is the
 * whole reason the arbitration put the vocabulary here.
 *
 * `fleetId` rides along because the fleet is this system's authorisation scope
 * everywhere else (`apps/api` filters every device query on it), and a report
 * owner carrying only half of that key would be the one place that disagreed.
 */
export const reportOwnerSchema = deviceSchema
  .pick({ id: true })
  .extend({ fleetId: fleetSchema.shape.fleetId });

export type ReportOwner = z.infer<typeof reportOwnerSchema>;

// ── row rendering ────────────────────────────────────────────────────────────

/** The dot in the device row. `live` is the pulsing one; there is no bar. */
export type DeviceDotState = 'live' | 'ok' | 'off';

export function deviceDotState(device: Device, now: number): DeviceDotState {
  if (!isReachable(device.lastSeenAt, now)) return 'off';
  return device.runningCount > 0 ? 'live' : 'ok';
}

/**
 * The three densities the mocks draw, in their own words:
 *   full   (web /devices)   `4 keys · 4 CLIs signed in · 2 running · answered 4s ago`
 *   window (macOS window)   `4 keys · 4 CLIs signed in · 2 running`
 *   compact (iPhone)        `4 keys · 2 running`
 */
export type RowDensity = 'full' | 'window' | 'compact';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * `2 Aug`. Hand-built rather than `toLocaleDateString` on purpose: a
 * locale-dependent format renders differently on the server and the client and
 * is a hydration mismatch (CP §3).
 */
export function formatPairedDate(epochMillis: number): string {
  const d = new Date(epochMillis);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** `3s ago`, `4m ago`, `2h ago`, `3 days ago` — the mocks' own phrasing. */
export function formatAgo(millis: number): string {
  const seconds = Math.max(0, Math.floor(millis / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

export function formatDeviceDetail(device: Device, now: number, density: RowDensity): string {
  const reachable = isReachable(device.lastSeenAt, now);

  if (!reachable) {
    const seen = device.lastSeenAt === null ? 'never seen' : `last seen ${formatAgo(now - device.lastSeenAt)}`;
    // The phone drops the word: at 393pt the dimming and the `Asleep` chip
    // already carry it, and the mock writes only `last seen 3 days ago`.
    return density === 'compact' ? seen : `unreachable · ${seen}`;
  }

  const parts: string[] = [];

  if (!capabilitiesFor(device.kind).acceptsWork) {
    // A phone states what it can do rather than what it lacks against a Mac.
    parts.push(`paired ${formatPairedDate(device.pairedAt)}`, 'dispatches only');
    if (density === 'full') parts.push('no keys held');
    return parts.join(' · ');
  }

  parts.push(`${device.keyCount} ${device.keyCount === 1 ? 'key' : 'keys'}`);
  if (density !== 'compact') parts.push(`${device.signedInRunners} CLIs signed in`);
  parts.push(device.runningCount > 0 ? `${device.runningCount} running` : 'idle');
  if (density === 'full' && device.lastSeenAt !== null) {
    parts.push(`answered ${formatAgo(now - device.lastSeenAt)}`);
  }
  return parts.join(' · ');
}

/** `4 paired · 2 can take work` — the header count on web `/devices`. */
export function formatFleetSummary(fleet: Fleet): string {
  const canWork = fleet.devices.filter(
    (d) => capabilitiesFor(d.kind).acceptsWork && isReachable(d.lastSeenAt, fleet.now),
  ).length;
  const paired = fleet.devices.length;
  return `${paired} paired · ${canWork} can take work`;
}
