import {
  DEVICE_STALE_AFTER_MS,
  formatMoney,
  isDeviceStale,
  type AdminDeviceRow,
  type AdminEntitlementRow,
  type AdminProviderRow,
  type FleetLinkHolder,
} from '@dossier/contract';

/**
 * The console's presentation decisions, as pure functions.
 *
 * Kept out of the components for one reason: these are where the design
 * contract is either honoured or broken — the meter that must not turn red,
 * the machine that must be dimmed rather than dropped, the chip tone that must
 * not be `--info`. A rule expressed as a function has a test; a rule expressed
 * inline in JSX has a reviewer.
 *
 * Nothing here reads the clock. Every function takes `now`, which the page
 * passes from the view's own `readAt`, so a server render and any later
 * hydration agree (CP §3: no `Date.now()` in render).
 */

/** `ok` and `neutral` only — deliberately no `info` case, and no `alert` case. */
export type ChipTone = 'ok' | 'neutral' | 'warn' | 'alert';

/**
 * How far along the meter is, clamped to the track.
 *
 * Clamped because a breached budget would otherwise paint past its own bar.
 * This is a real ratio of money spent to money allowed — not a progress
 * percentage, which DESIGN.md §5 forbids because a 4-to-60-minute job cannot
 * honestly compute one. The distinction is that this number is known exactly
 * and the other would be a guess.
 */
export function meterPercent(row: AdminProviderRow): number | null {
  if (row.limitCents === null || row.limitCents <= 0) return null;
  const used = row.settledCents + row.committedCents;
  return Math.max(0, Math.min(100, Math.round((used / row.limitCents) * 100)));
}

/**
 * A breached meter is `alert`, and `alert` is a WASH, a border and a label —
 * never a filled bar.
 *
 * The fill colour is not a parameter of this function and there is no red
 * variant of `.meterFill` in the stylesheet. That is what makes DESIGN.md §7's
 * "the single easiest thing to get wrong" structurally impossible here rather
 * than merely avoided.
 */
export function providerTone(row: AdminProviderRow): ChipTone {
  if (row.keyState === 'absent') return 'neutral';
  if (row.breached) return 'alert';
  return 'ok';
}

export function providerLabel(row: AdminProviderRow): string {
  if (row.limitCents === null) return 'no budget set';
  const used = formatMoney(row.settledCents + row.committedCents, 'exact');
  return `${used} / ${formatMoney(row.limitCents, 'exact')}`;
}

/**
 * The entitlement status chip.
 *
 * `grace` is `warn` rather than `alert`: the till is retrying a card and the
 * user is still entitled, so painting it as a failure would have support
 * telling somebody their subscription lapsed when it has not.
 *
 * There is no `info` case. DESIGN.md §2 re-scopes `--info` to provenance and
 * nothing else — never a status, on any surface.
 */
export function entitlementTone(row: AdminEntitlementRow): ChipTone {
  switch (row.status) {
    case 'active':
      return 'ok';
    case 'grace':
      return 'warn';
    case 'revoked':
      return 'alert';
    case 'lapsed':
      return 'neutral';
    default: {
      const _exhaustive: never = row.status;
      return _exhaustive;
    }
  }
}

/** `Stripe` / `App Store`, as the two tills are named to a person. */
export function sourceLabel(source: AdminEntitlementRow['source']): string {
  return source === 'apple' ? 'App Store' : 'Stripe';
}

export type DevicePresentation = {
  stale: boolean;
  /** What the row says instead of a heartbeat. Never blank. */
  detail: string;
};

/**
 * A machine's row, dimmed rather than dropped when it has gone quiet.
 *
 * The detail is stated in every case — `running 2`, `last seen 14 min ago`,
 * `never seen`. DESIGN.md §7 requires the state and the reason; a dimmed row
 * with no explanation is a bug report waiting to be filed.
 */
export function presentDevice(device: AdminDeviceRow, now: number): DevicePresentation {
  const stale = isDeviceStale(device, now);
  if (device.lastSeenAt === null) return { stale, detail: 'never seen' };
  if (!stale) {
    return {
      stale,
      detail: device.runningCount > 0 ? `running ${device.runningCount}` : 'reachable',
    };
  }
  return { stale, detail: `last seen ${relativeTime(device.lastSeenAt, now)}` };
}

/**
 * `just now`, `14 min ago`, `3 days ago`.
 *
 * Deliberately coarse and deliberately not locale-formatted: a support console
 * is read by a handful of operators, and an exact timestamp that needs a
 * timezone in its head is worse for the question being asked ("is this
 * happening now?") than a rounded interval. The absolute instant is available
 * on the audit rows, which are the record.
 *
 * Handles a future instant rather than printing `-3 min ago`: clocks between
 * two deployables drift, and a negative interval is a distraction, not a fact.
 */
export function relativeTime(at: number, now: number): string {
  const delta = now - at;
  if (delta < 0) return 'just now';
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/**
 * `2026-08-09 03:41 UTC`.
 *
 * Fixed-width, fixed-zone, no locale. An audit log read by two people in two
 * timezones must not render two different strings for one event, and
 * `toLocaleString` in a server render is the hydration mismatch CP §3 names.
 */
export function absoluteTime(at: number): string {
  const iso = new Date(at).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/**
 * The live tenancy, as an OPEN interval. `Held since 2026-08-09 00:00 UTC`.
 *
 * It takes a `FleetLinkHolder` and nothing else, and that is the point rather
 * than a convenience: there is no parameter an end date could arrive through,
 * so this function cannot render the `X → Y` form the ended tenancies use. A
 * live row drawn as a range with a blank right-hand side is exactly the
 * ambiguity `FleetTenancy.releasedAt` is non-nullable to prevent — it invites
 * the reader to supply an ending, and a reader who supplies one has concluded
 * something about who holds the fleet now.
 *
 * The presenters are where the design contract is honoured or broken, which is
 * why this rule is a function with a test rather than a line of JSX with a
 * reviewer.
 */
export function heldSince(holder: FleetLinkHolder): string {
  return `Held since ${absoluteTime(holder.linkedAt)}`;
}

/**
 * The records a detach could not decide about, in words.
 *
 * Null at zero, because an absent problem is not a row. A count that rendered
 * "0 records" on every healthy fleet is a number people learn to skip, and this
 * one matters exactly when it is not zero.
 *
 * It says *why* they are undecidable rather than only how many. A bare number
 * beside a blank cell reads as "never adopted", which is the specific
 * misreading `spec-DOS-admin-fleet-detach` §4 rejected both backfills to avoid:
 * these rows are not known to be un-adopted, they are not known either way.
 */
export function unstampedNote(count: number): string | null {
  if (count <= 0) return null;
  const records = count === 1 ? '1 subscription record' : `${count} subscription records`;
  return `${records} on these machines ${count === 1 ? 'was' : 'were'} written before adoption was recorded, so we cannot say whether ${count === 1 ? 'it' : 'they'} came with the fleet. Detaching leaves ${count === 1 ? 'it' : 'them'} where ${count === 1 ? 'it is' : 'they are'}.`;
}

export { DEVICE_STALE_AFTER_MS };
