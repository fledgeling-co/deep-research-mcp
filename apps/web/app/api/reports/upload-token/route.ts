import { NextResponse, type NextRequest } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { authenticateDevice, uploadTokenAllowed } from '@/lib/devices';
import { isOwnArtifactPathname } from '@/lib/reports/paths';
import { ALLOWED_UPLOAD_CONTENT_TYPES, MAX_ARTIFACT_BYTES } from '@/lib/reports/artifacts';

export const runtime = 'nodejs';

/** Ten minutes is long enough to upload 16 MiB on a bad connection and short enough to matter. */
const TOKEN_TTL_MS = 10 * 60 * 1000;

/** Thrown from `onBeforeGenerateToken` to refuse a pathname outside the device's prefix. */
const FORBIDDEN_PATHNAME = 'forbidden-pathname';

/**
 * Mint a short-lived token so the client can upload straight to Blob.
 *
 * Spec A7: a 60,000-token report plus its HTML can exceed Vercel's 4.5 MB
 * request-body cap, and CP §3 forbids piping file bytes through a Route Handler
 * to forward them on. So the publisher asks for a token, uploads direct, then
 * calls `POST /api/reports` to register the result.
 *
 * The pathname check here is half of the ownership guarantee. This route only
 * ever signs a pathname under the AUTHENTICATED device's own prefix, which is
 * what lets `publishReport` conclude that a blob living under
 * `reports/<device>/` was written by that device and no other.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const body = (await req.json()) as HandleUploadBody;

  // Only the token-generation event is device-authenticated. The completion
  // callback is delivered by Vercel's servers, not by a device, and carries no
  // Authorization header — demanding one would 401 a request that is not ours
  // to authenticate. Nothing here relies on it: registration is the explicit
  // POST /api/reports call, so a lost callback costs nothing.
  if (body.type !== 'blob.generate-client-token') {
    return NextResponse.json({ error: 'Unsupported event' }, { status: 400 });
  }

  const device = await authenticateDevice(req);
  if (!device) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });

  // The real guard on Blob spend: a stolen device credential can still only
  // burn 60 uploads an hour.
  if (!(await uploadTokenAllowed(device.publicId))) {
    return NextResponse.json({ error: 'Too many uploads' }, { status: 429 });
  }

  try {
    const result = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname) => {
        if (!isOwnArtifactPathname(pathname, device.publicId)) throw new Error(FORBIDDEN_PATHNAME);
        return {
          allowedContentTypes: ALLOWED_UPLOAD_CONTENT_TYPES,
          maximumSizeInBytes: MAX_ARTIFACT_BYTES,
          addRandomSuffix: true,
          validUntil: Date.now() + TOKEN_TTL_MS,
          tokenPayload: JSON.stringify({ devicePublicId: device.publicId }),
        };
      },
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof Error && err.message === FORBIDDEN_PATHNAME) {
      return NextResponse.json({ error: 'Pathname is not yours to write' }, { status: 403 });
    }
    // A Blob-side failure. Say nothing about it — the message can carry store
    // detail the caller has no business seeing (CP §4).
    return NextResponse.json({ error: 'Could not issue an upload token' }, { status: 400 });
  }
}
