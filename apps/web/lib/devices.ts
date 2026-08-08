import 'server-only';
import { isDeviceId, type ReportOwner } from '@dossier/contract';
import { ApiError, fleetApi, readCredential } from './fleet';
import { redis } from './redis';
import { ApiError, fleetApi } from './fleet';
import { underLimit } from './rate-limit';

/**
 * Who owns a report.
 *
 * This file used to register and authenticate a device of its own — an opaque
 * `publicId`, an HMAC-hashed secret, its own Mongo collection, its own
 * `POST /api/devices`. `DOS-pairing` landed a device first, and
 * ORCHESTRATOR.md § ARBITRATION settled which one survives: `packages/contract`
 * owns the device vocabulary, so a report is owned by a PAIRED device and there
 * is one device identity in the product rather than two.
 *
 * That was not merely a style choice. Both records were a Mongoose model named
 * `Device` on a collection named `devices`, and both apps read `MONGODB_URI`.
 * Pointed at one database, this app's registration wrote rows carrying neither
 * `id` nor `fleetId`, and `apps/api`'s unique compound index on
 * `{ fleetId, id }` would reject the SECOND such row with a duplicate-key
 * error. Two device tables was not a tidiness problem; it was a bug with a
 * reproduction.
 *
 * The credential is resolved through `apps/api` rather than verified here, for
 * the reason the BFF exists (BP §24): the pairing HMAC secret lives in one
 * process, and a second copy of it in this app would be a second place for it
 * to leak from and a second place for it to drift. `GET /v1/fleet` marks the
 * calling device `isSelf`, which is the resolution — no new endpoint, no shared
 * secret.
 */

/** Upload tokens per device per hour. The real guard on Blob spend. */
const UPLOAD_TOKENS_PER_DEVICE_PER_HOUR = 60;

/**
 * Resolution is a union rather than `ReportOwner | null`, so an outage cannot
 * be reported as a refusal.
 *
 * A null return would collapse "you are not paired" and "the pairing service is
 * down" into one answer, and a caller told 401 when the truth is 502 retries
 * with the same credential for ever. This is the same discipline the published
 * report page applies to its four unavailable states: name which one it is.
 */
export type OwnerResolution =
  | { ok: true; owner: ReportOwner }
  | { ok: false; status: 401 | 502 };

function bearerFrom(req: Request): string | null {
  const header = req.headers.get('authorization');
  if (!header?.toLowerCase().startsWith('bearer ')) return null;
  const value = header.slice('bearer '.length).trim();
  return value.length > 0 ? value : null;
}

/**
 * Resolve a request to the paired device that made it.
 *
 * **The `Authorization` header, and deliberately not the credential cookie.**
 * `lib/http.ts` records that this API's CSRF safety rests on exactly that: a
 * cross-origin page cannot set an `Authorization` header without a preflight,
 * and we send no CORS headers to pass one. Reading the httpOnly credential
 * cookie here would make every publish and revoke forgeable by any page on the
 * internet, which is a far larger hole than the convenience is worth.
 *
 * The publishers are the native clients and the app MCP server, all of which
 * send the header. A browser surface that needs to publish should get a BFF
 * route that reads the cookie and applies `sameOrigin`, the way `/claim` does —
 * not a widening of this function.
 */
export async function resolveOwner(req: Request): Promise<OwnerResolution> {
  const credential = bearerFrom(req);
  if (credential === null) return { ok: false, status: 401 };
  return resolveOwnerFromCredential(credential);
}

/**
 * The same resolution for a BROWSER, whose credential is the httpOnly cookie
 * rather than an `Authorization` header.
 *
 * `/claim` is a page a person opens, so it cannot send a header — the device
 * credential is in a cookie this app set at pairing. `lib/http.ts` already
 * describes this exact split and names `/claim` as the route that takes it:
 * cookie-authenticated mutations get `sameOrigin`, header-authenticated device
 * routes do not (and must not, because the native clients send no `Origin`).
 *
 * **This is not a widening of `resolveOwner`.** The header path stays
 * header-only. A caller reaching this function must additionally hold a signed
 * -in session and pass `sameOrigin`, which is what keeps the CSRF property that
 * file spells out: a cross-origin page can send the cookie, but it cannot get
 * past the origin check or produce a session for the account it is attacking.
 */
export async function resolveBrowserOwner(): Promise<OwnerResolution> {
  const credential = await readCredential();
  if (credential === null) return { ok: false, status: 401 };
  return resolveOwnerFromCredential(credential);
}

async function resolveOwnerFromCredential(credential: string): Promise<OwnerResolution> {
  let fleet;
  try {
    fleet = await fleetApi.fleet(credential);
  } catch (error) {
    // 401/403 from upstream is a real refusal; anything else is our problem,
    // not the caller's, and must not be dressed up as one.
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      return { ok: false, status: 401 };
    }
    return { ok: false, status: 502 };
  }

  const self = fleet.devices.find((device) => device.isSelf);
  // `isDeviceId` is not defensive padding. The id goes on to be embedded in the
  // Blob pathname pattern that decides which device may register which
  // artifact, and an id that is not the shape `apps/api` mints has no business
  // reaching that regex.
  if (self === undefined || !isDeviceId(self.id)) return { ok: false, status: 401 };

  return { ok: true, owner: { id: self.id, fleetId: fleet.fleetId } };
}

/**
 * A stolen device credential can still only burn 60 uploads an hour.
 *
 * Keyed on the device id rather than the address: the address is
 * attacker-controlled off Vercel's edge (CP §6.4), and this is the limit that
 * guards something which costs money, so it may not rest on a header.
 *
 * `underLimit` moved to `lib/rate-limit.ts` when `DOS-exports` became its second
 * consumer, and its TTL is self-healing there — the `INCR`-then-`EXPIRE`-only-on-1
 * shape it had here is the permanent-lockout case CP §6.11 names.
 */
export function uploadTokenAllowed(deviceId: string): Promise<boolean> {
  return underLimit(`device:upload-token:${deviceId}`, UPLOAD_TOKENS_PER_DEVICE_PER_HOUR, 3600);
}
