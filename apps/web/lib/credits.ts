import 'server-only';
import {
  creditsResponseSchema,
  topUpHandoffSchema,
  type CreditsResponse,
  type TopUpHandoff,
} from '@dossier/contract';

/**
 * The server-only credits client for `apps/api`.
 *
 * Same shape and same reason as `./ledger`: the browser never calls the API
 * directly, so the device credential stays in an httpOnly cookie its own
 * JavaScript cannot read (BP §24).
 *
 * The response is **parsed**, not cast. It is the one read in this app whose
 * shape decides whether a purchase control is rendered at all, and CP §1 is
 * explicit that a `res.json()` crossing a trust boundary gets a runtime schema
 * rather than an assertion. A malformed body must fail here rather than reach a
 * component that would then have to guess which arm it holds.
 */

const API_BASE = process.env.DOSSIER_API_URL ?? 'http://localhost:3101';

export class CreditsApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'CreditsApiError';
  }
}

export const creditsApi = {
  async view(credential: string): Promise<CreditsResponse> {
    const response = await fetch(`${API_BASE}/v1/credits`, {
      headers: { accept: 'application/json', authorization: `Bearer ${credential}` },
      // Live state: a balance cached across a run that spent it would show
      // somebody headroom they no longer have.
      cache: 'no-store',
      // CP §6.12: every outbound server-to-server fetch bounds its wait.
      signal: AbortSignal.timeout(8_000),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new CreditsApiError(response.status, detail.slice(0, 500) || response.statusText);
    }

    const parsed = creditsResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new CreditsApiError(502, 'The credits response did not match the contract');
    }
    return parsed.data;
  },

  /**
   * Ask the API to begin a purchase. **Grants nothing** — the answer is either a
   * checkout to send the browser to, or a stated refusal to render.
   *
   * The handoff is parsed rather than cast for the same reason the view is: it
   * carries a URL this app is about to redirect a person to, and an unchecked
   * body is how an open redirect gets in.
   */
  async startTopUp(credential: string, cents: number): Promise<TopUpHandoff> {
    const response = await fetch(`${API_BASE}/v1/credits/top-up`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${credential}`,
      },
      body: JSON.stringify({ cents }),
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new CreditsApiError(response.status, detail.slice(0, 500) || response.statusText);
    }

    const parsed = topUpHandoffSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new CreditsApiError(502, 'The top-up response did not match the contract');
    }
    // A checkout URL is a value this app hands to a browser. `z.string()` would
    // accept `javascript:` — the exact defect `DOS-app-mcp` found in its own
    // report links — so the scheme is checked before it can become a redirect.
    if (parsed.data.ok && !/^https:\/\//u.test(parsed.data.checkoutUrl)) {
      throw new CreditsApiError(502, 'The checkout link was not an https URL');
    }
    return parsed.data;
  },
};
