import { NextResponse } from 'next/server';
import { z } from 'zod';
import { bootstrapBrowserFleet, fleetApi, readCredential } from '@/lib/fleet';
import { errorResponse } from '../../devices/error-response';

/**
 * BFF: issue a pairing code, and poll one.
 *
 * `POST` with no credential bootstraps a fleet for this browser — the free path
 * needs no account, so arriving here with nothing must still produce a code.
 */
export async function POST(): Promise<NextResponse> {
  const credential = (await readCredential()) ?? (await bootstrapBrowserFleet());

  try {
    const issued = await fleetApi.issueCode(credential);
    // The code and its URI are exactly what the panel renders; nothing else
    // from the upstream response is passed on.
    return NextResponse.json({
      codeId: issued.codeId,
      code: issued.code,
      issuedAt: issued.issuedAt,
      expiresAt: issued.expiresAt,
      uri: issued.uri,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

const codeIdSchema = z.string().min(1).max(64);

/** The countdown and the spent frame both read this. */
export async function GET(request: Request): Promise<NextResponse> {
  const credential = await readCredential();
  if (credential === null) {
    return NextResponse.json({ error: 'This browser is not paired yet' }, { status: 401 });
  }

  const codeId = codeIdSchema.safeParse(new URL(request.url).searchParams.get('codeId'));
  if (!codeId.success) {
    return NextResponse.json({ error: 'A code id is required' }, { status: 400 });
  }

  try {
    return NextResponse.json(await fleetApi.codeState(credential, codeId.data));
  } catch (error) {
    return errorResponse(error);
  }
}
