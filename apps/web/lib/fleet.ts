import 'server-only';
import { cookies } from 'next/headers';
import type {
  CodeStateResponse,
  Device,
  DispatchDecision,
  Fleet,
  RedeemResponse,
} from '@dossier/contract';

/**
 * The server-only client for `apps/api`.
 *
 * The browser never calls the API directly (BP §24). Every call goes out from
 * the server with the device credential attached here, so the credential lives
 * in an httpOnly cookie the page's own JavaScript cannot read — which is the
 * point: a credential readable by script is a credential an injected script
 * takes.
 */

const API_BASE = process.env.DOSSIER_API_URL ?? 'http://localhost:3101';

/** The device credential for this browser session. */
export const CREDENTIAL_COOKIE = 'dossier_device';

const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: 60 * 60 * 24 * 365,
} as const;

export async function readCredential(): Promise<string | null> {
  const store = await cookies();
  return store.get(CREDENTIAL_COOKIE)?.value ?? null;
}

export async function storeCredential(credential: string): Promise<void> {
  const store = await cookies();
  store.set(CREDENTIAL_COOKIE, credential, COOKIE_OPTIONS);
}

export async function clearCredential(): Promise<void> {
  const store = await cookies();
  store.delete(CREDENTIAL_COOKIE);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function call<T>(
  path: string,
  init: { method?: string; body?: unknown; credential?: string | null } = {},
): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.credential != null) headers.authorization = `Bearer ${init.credential}`;

  const response = await fetch(`${API_BASE}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    // The fleet is live state — a machine's reachability is the whole point of
    // the page, and a cached one would be a screen confidently showing a Mac as
    // awake because it was awake a minute ago.
    cache: 'no-store',
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new ApiError(response.status, detail.slice(0, 500) || response.statusText);
  }
  return (await response.json()) as T;
}

export type IssuedCodeResponse = {
  fleetId: string;
  codeId: string;
  code: string;
  issuedAt: number;
  expiresAt: number;
  uri: string;
};

export const fleetApi = {
  fleet: (credential: string): Promise<Fleet> => call('/v1/fleet', { credential }),

  rename: (credential: string, id: string, name: string): Promise<Device> =>
    call(`/v1/devices/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name }, credential }),

  unpair: (credential: string, id: string): Promise<{ unpaired: true }> =>
    call(`/v1/devices/${encodeURIComponent(id)}`, { method: 'DELETE', credential }),

  issueCode: (credential: string | null): Promise<IssuedCodeResponse> =>
    call('/v1/pairing/codes', { method: 'POST', body: { transport: 'cloud' }, credential }),

  codeState: (credential: string, codeId: string): Promise<CodeStateResponse> =>
    call(`/v1/pairing/codes/${encodeURIComponent(codeId)}`, { credential }),

  redeem: (body: {
    code: string;
    kind: 'web';
    name: string;
    installationId: string;
  }): Promise<RedeemResponse> => call('/v1/pairing/redeem', { method: 'POST', body }),

  preflight: (credential: string, targetId: string): Promise<DispatchDecision> =>
    call('/v1/dispatch/preflight', { method: 'POST', body: { targetId }, credential }),
};

/**
 * Join this browser to a fleet of its own.
 *
 * The product's shape is "pairing your own machines is free and needs no
 * account", so a browser arriving at /devices/pair with nothing must end up
 * able to show a code. It does that the same way a phone would: the first
 * unauthenticated issue creates a fleet, the browser redeems that code itself
 * as a `web` device, and keeps the credential.
 *
 * Deliberately NOT a special "make me a session" endpoint. The browser is a
 * paired client like any other — it can dispatch and holds no keys — and it
 * appears in the fleet list as one, using the row vocabulary the contract
 * already renders for a phone. Accounts, when `DOS-auth-billing` lands, claim
 * an existing fleet rather than replacing this.
 */
export async function bootstrapBrowserFleet(): Promise<string> {
  const first = await fleetApi.issueCode(null);
  const redeemed = await fleetApi.redeem({
    code: first.code,
    kind: 'web',
    name: 'This browser',
    installationId: `web-${first.fleetId}`,
  });
  if (!redeemed.ok) {
    throw new ApiError(500, `Could not start a fleet: ${redeemed.message}`);
  }
  await storeCredential(redeemed.credential);
  return redeemed.credential;
}
