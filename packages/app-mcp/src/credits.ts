/**
 * Credits, read and never granted.
 *
 * **The absence in this file is the design.** `apps/api`'s credits controller
 * carries two routes: `GET /v1/credits`, and `POST /v1/credits/top-up`, which
 * reaches a payment provider and returns a checkout handoff. Only the first is
 * reachable from here, and the second is not omitted for scope — an agent that
 * can open a checkout is an agent that can begin taking money from somebody who
 * is not at the keyboard.
 *
 * The controller's own header states the property this preserves:
 *
 * > **There is no route that adds credits.** A balance rises only through
 * > `CreditsService.grantFromPayment`, which a verified payment webhook calls…
 * > an endpoint taking `{ cents }` and adding them, however well guarded, is one
 * > refactor away from being reachable by anybody who can authenticate a device.
 *
 * Held by a test rather than by review: `get_credits` is asserted to issue
 * exactly one request, `GET`, to a URL ending `/v1/credits`, so an edit that
 * reaches the till turns the suite red.
 *
 * As in `control.ts`, there is no local type for a balance or a view. The
 * contract owns them and the compiler refuses a second definition.
 */

import { creditsResponseSchema, type CreditsResponse, type CreditsView } from '@dossier/contract';
import type { DossierClient } from './client.js';
import type { ControlFailure } from './control.js';

export const CREDITS_PATH = '/v1/credits';

export type { CreditsResponse, CreditsView };

/**
 * The credits view, as the server resolved it.
 *
 * The gate is decided server-side — `credits.controller.ts` says why: *"so three
 * clients cannot disagree about it, and so a client that forgot to check cannot
 * render a balance to somebody who has none"*. This is the fourth client, and it
 * does not get a vote either. It renders what it is handed.
 */
export async function getCredits(
  client: DossierClient,
): Promise<CreditsResponse | ControlFailure> {
  const result = await client.json<unknown>(CREDITS_PATH);
  if (!result.ok) return { ok: false, message: result.message };

  const parsed = creditsResponseSchema.safeParse(result.value);
  if (!parsed.success) {
    return {
      ok: false,
      // Field paths only, never values (CP §1, CP §4 A09). A credits body
      // carries a balance, and a balance is the user's financial position.
      message:
        'The deployment answered with a credits view this server could not read. Fields at ' +
        `fault: ${parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ')}.`,
    };
  }
  return parsed.data;
}
