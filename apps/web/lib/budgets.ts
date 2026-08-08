import 'server-only';
import type {
  BudgetsResponse,
  ProviderId,
  SetBudgetRequest,
  SpendDecision,
} from '@dossier/contract';

/**
 * The server-only budgets client for `apps/api`.
 *
 * Same shape and same reason as `./fleet`: the browser never calls the API
 * directly, so the device credential stays in an httpOnly cookie its own
 * JavaScript cannot read (BP §24).
 *
 * One extra property matters here. **No function in this module can carry key
 * material**, because no endpoint it calls accepts any — the write path takes a
 * masked display string and the read path returns one. A key on this hop would
 * be a key in a server log the first time someone turned on request logging.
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
    // A budget position is live state. A cached one would show a person $18
    // of headroom that a run consumed a minute ago, which is the number they
    // are about to make a spending decision against.
    cache: 'no-store',
    // CP §6.12: every outbound server-to-server fetch bounds its wait.
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new BudgetApiError(response.status, detail.slice(0, 500) || response.statusText);
  }
  return (await response.json()) as T;
}

export class BudgetApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'BudgetApiError';
  }
}

export const budgetsApi = {
  list: (credential: string): Promise<BudgetsResponse> => call('/v1/budgets', { credential }),

  setBudget: (
    credential: string,
    provider: ProviderId,
    body: SetBudgetRequest,
  ): Promise<BudgetsResponse> =>
    call(`/v1/budgets/${encodeURIComponent(provider)}`, { method: 'PUT', body, credential }),

  clearBudget: (credential: string, provider: ProviderId): Promise<BudgetsResponse> =>
    call(`/v1/budgets/${encodeURIComponent(provider)}`, { method: 'DELETE', credential }),

  preflight: (
    credential: string,
    estimate: { lowUsd: number; highUsd: number },
    requested: ProviderId[],
  ): Promise<SpendDecision> =>
    call('/v1/budgets/preflight', { method: 'POST', body: { estimate, requested }, credential }),
};
