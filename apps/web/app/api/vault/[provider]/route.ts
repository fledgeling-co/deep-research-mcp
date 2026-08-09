import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  PROVIDER_IDS,
  VAULT_DISCLOSURE_VERSION,
  VAULT_UNCONFIGURED_REASON,
  type ProviderId,
} from '@dossier/contract';
import { readCredential } from '@/lib/fleet';
import { VaultApiError, vaultApi } from '@/lib/vault';

/**
 * BFF: deposit and revoke a provider key held for cloud execution.
 *
 * **The only route handler in `apps/web` that accepts key material.** Session
 * first, then the call (BP §24, BP §10). The provider comes from the path and
 * the fleet from the credential, so a caller cannot deposit against somebody
 * else's fleet — the API's query is scoped by the fleet the credential resolved
 * to and this handler has no way to override it.
 *
 * Nothing here logs. Not the body, not the parse issues, not the upstream
 * failure's request — `parsed.error.issues` is deliberately NOT returned to the
 * caller either, unlike the budgets route beside it, because a Zod issue for a
 * failed `min(8)` on `key` carries the received value's length and a `received`
 * echo is one library change from carrying the value.
 */

export const runtime = 'nodejs';

/**
 * `.strict()`, so an undeclared field is a 400.
 *
 * `acknowledgedDisclosure` is a literal, mirroring `depositKeyRequestSchema`
 * and the API's own DTO: a client that has not rendered the current disclosure
 * cannot deposit, at any of the three layers it would have to pass.
 */
const depositBodySchema = z
  .object({
    key: z.string().min(8).max(400),
    acknowledgedDisclosure: z.literal(VAULT_DISCLOSURE_VERSION),
  })
  .strict();

const revokeBodySchema = z.object({ reason: z.string().max(200).optional() }).strict();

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

  const parsed = depositBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'A key and the current disclosure are both required.' },
      { status: 400 },
    );
  }

  try {
    return NextResponse.json(await vaultApi.deposit(credential, known, parsed.data));
  } catch (error) {
    return vaultErrorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: Params): Promise<NextResponse> {
  const credential = await readCredential();
  if (credential === null) {
    return NextResponse.json({ error: 'This browser is not paired yet' }, { status: 401 });
  }

  const { provider } = await params;
  const known = knownProvider(provider);
  if (known === null) {
    return NextResponse.json({ error: 'That is not a provider Dossier supports' }, { status: 404 });
  }

  const parsed = revokeBodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: 'A reason is optional and short.' }, { status: 400 });
  }

  try {
    return NextResponse.json(await vaultApi.revoke(credential, known, parsed.data.reason));
  } catch (error) {
    return vaultErrorResponse(error);
  }
}

/** A path segment is untrusted input and is narrowed before it indexes anything. */
function knownProvider(value: string): ProviderId | null {
  return PROVIDER_IDS.find((p) => p === value) ?? null;
}

/**
 * One case gets a real sentence rather than "that did not work", and it is the
 * 409.
 *
 * A deployment with no key-encryption key refuses every deposit, and a generic
 * failure would send a person to try again for ever. The sentence is taken from
 * `VAULT_UNCONFIGURED_REASON` — the contract's own words — rather than
 * forwarded from upstream: the API's body is a Nest exception envelope written
 * for a machine, and forwarding it would put `statusCode` and `error` in front
 * of a person while risking internals (CP §4 A05). The deposit route raises 409
 * for exactly this one condition, so the mapping is not a guess.
 */
export function vaultErrorResponse(error: unknown): NextResponse {
  if (error instanceof VaultApiError) {
    if (error.status === 409) {
      return NextResponse.json({ error: VAULT_UNCONFIGURED_REASON }, { status: 409 });
    }
    return NextResponse.json({ error: 'That did not work' }, { status: error.status });
  }
  return NextResponse.json({ error: 'That did not work' }, { status: 502 });
}
