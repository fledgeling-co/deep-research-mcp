import 'server-only';
import type { LedgerPage } from '@dossier/contract';

/**
 * The server-only ledger client for `apps/api`.
 *
 * Same shape and same reason as `./budgets`: the browser never calls the API
 * directly, so the device credential stays in an httpOnly cookie its own
 * JavaScript cannot read (BP §24).
 *
 * The ledger is the most sensitive read surface in the product — it is a list
 * of what a person has been researching, with a price against each one — so
 * this module is `server-only` for a stronger reason than convention.
 */

const API_BASE = process.env.DOSSIER_API_URL ?? 'http://localhost:3101';

export class LedgerApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LedgerApiError';
  }
}

export const ledgerApi = {
  async page(
    credential: string,
    options: { cursor?: string | null; limit?: number } = {},
  ): Promise<LedgerPage> {
    const query = new URLSearchParams();
    // A cursor is opaque and comes back from the API; it is still encoded on
    // the way out rather than concatenated, because it reaches this function
    // from a URL the user can edit.
    if (options.cursor !== undefined && options.cursor !== null && options.cursor !== '') {
      query.set('cursor', options.cursor);
    }
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    const suffix = query.toString() === '' ? '' : `?${query.toString()}`;

    const response = await fetch(`${API_BASE}/v1/ledger${suffix}`, {
      headers: { accept: 'application/json', authorization: `Bearer ${credential}` },
      // Live state: a run committing while this page is cached would show a
      // person a total that disagrees with the budget board beside it.
      cache: 'no-store',
      // CP §6.12: every outbound server-to-server fetch bounds its wait.
      signal: AbortSignal.timeout(8_000),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new LedgerApiError(response.status, detail.slice(0, 500) || response.statusText);
    }
    return (await response.json()) as LedgerPage;
  },
};
