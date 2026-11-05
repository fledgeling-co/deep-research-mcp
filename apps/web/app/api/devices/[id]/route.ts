import { NextResponse } from 'next/server';
import { z } from 'zod';
import { MAX_DEVICE_NAME_LENGTH } from '@dossier/contract';
import { clearCredential, fleetApi, readCredential } from '@/lib/fleet';
import { errorResponse } from '../error-response';

/** `.strict()` so an undeclared field is a 400 rather than a silent drop (BP §10). */
const renameBodySchema = z
  .object({ name: z.string().trim().min(1).max(MAX_DEVICE_NAME_LENGTH) })
  .strict();

type Params = { params: Promise<{ id: string }> };

/**
 * BFF: rename.
 *
 * The device id comes from the path and the fleet from the credential, so a
 * caller cannot name a device in someone else's fleet — the API's query is
 * scoped by the fleet the credential resolved to, and this handler has no way
 * to override it.
 */
export async function PATCH(request: Request, { params }: Params): Promise<NextResponse> {
  const credential = await readCredential();
  if (credential === null) {
    return NextResponse.json({ error: 'This browser is not paired yet' }, { status: 401 });
  }

  const parsed = renameBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'A machine needs a name, up to 60 characters' }, { status: 400 });
  }

  const { id } = await params;
  try {
    return NextResponse.json(await fleetApi.rename(credential, id, parsed.data.name));
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * BFF: unpair.
 *
 * Unpairing THIS browser also drops its own credential cookie — leaving a
 * cookie that no longer authenticates anything would give every later request
 * a 401 the user could not clear without knowing to delete a cookie.
 */
export async function DELETE(_request: Request, { params }: Params): Promise<NextResponse> {
  const credential = await readCredential();
  if (credential === null) {
    return NextResponse.json({ error: 'This browser is not paired yet' }, { status: 401 });
  }

  const { id } = await params;
  try {
    const fleet = await fleetApi.fleet(credential);
    const self = fleet.devices.find((device) => device.isSelf);

    await fleetApi.unpair(credential, id);
    if (self?.id === id) await clearCredential();

    return NextResponse.json({ unpaired: true, wasSelf: self?.id === id });
  } catch (error) {
    return errorResponse(error);
  }
}
