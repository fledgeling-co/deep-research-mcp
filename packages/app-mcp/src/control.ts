/**
 * Fleet and budgets, read straight into `@dossier/contract`'s own schemas.
 *
 * There is no local type for a device, a budget row or a spend decision, and
 * that is the point of this package living inside the workspace: the compiler
 * refuses a second definition rather than a reviewer noticing one.
 * `ORCHESTRATOR.md` records what the alternative cost — two device tables that
 * had an actual duplicate-key reproduction.
 */

import { z } from 'zod';
import {
  budgetsResponseSchema,
  fleetSchema,
  spendDecisionSchema,
  type BudgetsResponse,
  type Fleet,
  type ProviderId,
  type SpendDecision,
} from '@dossier/contract';
import type { DossierClient } from './client.js';

export const FLEET_PATH = '/v1/fleet';
export const BUDGETS_PATH = '/v1/budgets';
export const BUDGET_PREFLIGHT_PATH = '/v1/budgets/preflight';

export type ControlFailure = { ok: false; message: string };

export function isControlFailure(value: unknown): value is ControlFailure {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false;
}

async function read<T>(
  client: DossierClient,
  path: string,
  schema: z.ZodType<T>,
  what: string,
  init: { method?: 'POST'; body?: unknown } = {},
): Promise<T | ControlFailure> {
  const result = await client.json<unknown>(path, init);
  if (!result.ok) return { ok: false, message: result.message };

  const parsed = schema.safeParse(result.value);
  if (!parsed.success) {
    return {
      ok: false,
      // Field paths only. A budget row carries spend figures and a masked key
      // (CP §1, and CP §4 A09 on what may be logged).
      message:
        `The deployment answered with ${what} this server could not read. Fields at fault: ` +
        `${parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ')}.`,
    };
  }
  return parsed.data;
}

export function getFleet(client: DossierClient): Promise<Fleet | ControlFailure> {
  return read(client, FLEET_PATH, fleetSchema, 'a fleet');
}

export function getBudgets(client: DossierClient): Promise<BudgetsResponse | ControlFailure> {
  return read(client, BUDGETS_PATH, budgetsResponseSchema, 'a budget board');
}

/**
 * Advisory: would this run fit, before anything is started?
 *
 * `apps/api`'s own comment on this route says it "reserves nothing" and feeds
 * the composer's "Before you spend" card. That is exactly what an agent needs
 * before calling `create_research`, and it is free — so this server offers it
 * as its own tool rather than leaving the only way to learn about a budget be
 * to try to spend it.
 */
export function preflightBudget(
  client: DossierClient,
  input: { lowUsd: number; highUsd: number; requested: ProviderId[] },
): Promise<SpendDecision | ControlFailure> {
  return read(client, BUDGET_PREFLIGHT_PATH, spendDecisionSchema, 'a spend decision', {
    method: 'POST',
    body: {
      estimate: { lowUsd: input.lowUsd, highUsd: input.highUsd },
      requested: input.requested,
    },
  });
}
