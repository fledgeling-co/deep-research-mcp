import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  MAX_LIMIT_CENTS,
  MIN_WARN_THRESHOLD,
  PROVIDER_IDS,
  type ProviderId,
} from '@dossier/contract';
import { BudgetApiError, budgetsApi } from '@/lib/budgets';
import { readCredential } from '@/lib/fleet';

/**
 * BFF: set and clear a per-provider budget.
 *
 * Session first, then the call (BP §24, BP §10). The provider comes from the
 * path and the fleet from the credential, so a caller cannot set a limit on
 * someone else's key — the API's query is scoped by the fleet the credential
 * resolved to and this handler has no way to override it.
 */

/** `.strict()`, so an undeclared field — a `key`, say — is a 400 (BP §10). */
const setBudgetBodySchema = z
  .object({
    limitCents: z.number().int().min(0).max(MAX_LIMIT_CENTS),
    warnThreshold: z.number().min(MIN_WARN_THRESHOLD).lt(1).optional(),
  })
  .strict();

type Params = { params: Promise<{ provider: string }> };

export async function PUT(request: Request, { params }: Params): Promise<NextResponse> {
  const credential = await readCredential();
  if (credential === null) {
    return NextResponse.json({ error: 'This browser is not paired yet' }, { status: 401 });
  }

  const { provider } = await params;
  const known = knownProvider(provider);
  if (known === null) {
    return NextResponse.json({ error: 'That is not a provider Dossier supports' }, { status: 404 });
  }

  const parsed = setBudgetBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'A budget needs a limit in cents, and a warn threshold between 0.5 and 1.' },
      { status: 400 },
    );
  }

  try {
    return NextResponse.json(
      await budgetsApi.setBudget(credential, known, {
        limitCents: parsed.data.limitCents,
        period: 'calendar-month',
        warnThreshold: parsed.data.warnThreshold ?? 0.8,
      }),
    );
  } catch (error) {
    return budgetErrorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: Params): Promise<NextResponse> {
  const credential = await readCredential();
  if (credential === null) {
    return NextResponse.json({ error: 'This browser is not paired yet' }, { status: 401 });
  }

  const { provider } = await params;
  const known = knownProvider(provider);
  if (known === null) {
    return NextResponse.json({ error: 'That is not a provider Dossier supports' }, { status: 404 });
  }

  try {
    return NextResponse.json(await budgetsApi.clearBudget(credential, known));
  } catch (error) {
    return budgetErrorResponse(error);
  }
}

/** A path segment is untrusted input and is narrowed before it indexes anything. */
function knownProvider(value: string): ProviderId | null {
  return PROVIDER_IDS.find((p) => p === value) ?? null;
}

export function budgetErrorResponse(error: unknown): NextResponse {
  if (error instanceof BudgetApiError) {
    // The upstream body is not forwarded: it is written for a machine and can
    // carry internals (CP §4 A05).
    return NextResponse.json({ error: 'That did not work' }, { status: error.status });
  }
  return NextResponse.json({ error: 'That did not work' }, { status: 502 });
}
