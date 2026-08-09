import 'server-only';
import type {
  DepositKeyRequest,
  ProviderId,
  VaultStatusResponse,
} from '@dossier/contract';

/**
 * The server-only vault client for `apps/api`.
 *
 * **This is the one module in `apps/web` whose request bodies can contain a
 * provider key**, and `lib/budgets.ts`'s header says the opposite about itself
 * for exactly that reason: keeping every other hop free of key material is what
 * makes this file the single answer to "where does a key travel".
 *
 * Three consequences follow, and each is deliberate rather than incidental:
 *
 * - `import 'server-only'` at the top, so a client bundle that reaches for this
 *   is a build error rather than a key in a browser (CP §3).
 * - No logging in this file. Not of the body, not of the path with a query, not
 *   of a failure's request. A key in a server log is the failure mode CP §4 A09
 *   is about, and the cheapest way not to have one is to have no log statement
 *   here at all.
 * - The credential still rides an httpOnly cookie the browser's own JavaScript
 *   cannot read (BP §24), same as every other hop.
 */

const API_BASE = process.env.DOSSIER_API_URL ?? 'http://localhost:3101';

async function call<T>(
  path: string,
  init: { method?: string; body?: unknown; credential: string },
): Promise<T> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    authorization: `Bearer ${init.credential}`,
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';

  const response = await fetch(`${API_BASE}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
    // CP §6.12: every outbound server-to-server fetch bounds its wait.
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new VaultApiError(response.status, detail.slice(0, 500) || response.statusText);
  }
  return (await response.json()) as T;
}

export class VaultApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'VaultApiError';
  }
}

export const vaultApi = {
  status: (credential: string): Promise<VaultStatusResponse> => call('/v1/vault', { credential }),

  deposit: (
    credential: string,
    provider: ProviderId,
    body: DepositKeyRequest,
  ): Promise<VaultStatusResponse> =>
    call(`/v1/vault/${encodeURIComponent(provider)}`, { method: 'PUT', body, credential }),

  revoke: (
    credential: string,
    provider: ProviderId,
    reason?: string,
  ): Promise<VaultStatusResponse> =>
    call(`/v1/vault/${encodeURIComponent(provider)}`, {
      method: 'DELETE',
      body: reason === undefined ? {} : { reason },
      credential,
    }),
};
