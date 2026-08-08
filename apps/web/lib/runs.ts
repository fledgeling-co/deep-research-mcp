import 'server-only';
import type { Run, RunListResponse, StartRunRequest, StartRunResponse } from '@dossier/contract';

/**
 * The runs API client.
 *
 * Separate from `lib/fleet.ts` for the same reason `lib/budgets.ts` is: a
 * failure reading runs must be distinguishable from a failure reading the
 * fleet, so a page can drop one card without taking the other down with it.
 */

const API_BASE = process.env.DOSSIER_API_URL ?? 'http://localhost:3110';

export class RunApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'RunApiError';
  }
}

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
    // A run's progress is live state. A cached read would show a stalled run as
    // running, which is the exact thing this feature exists to prevent — and it
    // would be the UI, not the engine, telling the lie.
    cache: 'no-store',
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new RunApiError(response.status, detail.slice(0, 500) || response.statusText);
  }
  return (await response.json()) as T;
}

export const runsApi = {
  list: (credential: string): Promise<RunListResponse> => call('/v1/runs', { credential }),

  find: (credential: string, id: string): Promise<Run> =>
    call(`/v1/runs/${encodeURIComponent(id)}`, { credential }),

  /**
   * Starting returns a 200 whether it started or was refused: a refusal is a
   * screen with a reason and a route out, not an error path.
   */
  start: (credential: string, body: StartRunRequest): Promise<StartRunResponse> =>
    call('/v1/runs', { method: 'POST', body, credential }),

  stop: (credential: string, id: string): Promise<Run> =>
    call(`/v1/runs/${encodeURIComponent(id)}/stop`, { method: 'POST', credential }),
};
