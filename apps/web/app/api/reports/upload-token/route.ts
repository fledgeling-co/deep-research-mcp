import { NextResponse, type NextRequest } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { resolveOwner, uploadTokenAllowed } from '@/lib/devices';
import { ownerRefusal } from '@/lib/http';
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
  // to authenticate.
  //
  // It is passed through to `handleUpload` rather than refused. `handleUpload`
  // puts a callbackUrl in every token it mints, so in production Vercel DOES
  // POST a completion event back to this route; answering 400 would make every
  // successful upload log a failed callback and be retried. `handleUpload`
  // verifies that event's signature itself, and with no `onUploadCompleted`
  // handler it simply acknowledges — which is right, because nothing here
  // depends on the callback. Ownership is established at register time by
  // head()-ing the blob, which behaves identically in dev, where Blob webhooks
  // never fire at all (CP §3).
  if (body.type === 'blob.generate-client-token') {
    const resolved = await resolveOwner(req);
    if (!resolved.ok) return ownerRefusal(resolved.status);
    const { owner } = resolved;

    // The real guard on Blob spend: a stolen device credential can still only
    // burn 60 uploads an hour.
    if (!(await uploadTokenAllowed(owner.id))) {
      return NextResponse.json({ error: 'Too many uploads' }, { status: 429 });
    }

    // The ownership check runs HERE, on the pathname the request itself carries,
    // rather than inside `onBeforeGenerateToken`. Throwing from that callback
    // does refuse the token, but `handleUpload` wraps the error in its own, so
    // the reason cannot be recovered afterwards and a deliberate refusal comes
    // back indistinguishable from a Blob outage — the caller is told 400 "try
    // again" when the truth is 403 "that is not yours to write".
    const { pathname } = body.payload;
    if (!isOwnArtifactPathname(pathname, owner.id)) {
      return NextResponse.json({ error: 'Pathname is not yours to write' }, { status: 403 });
    }

    try {
      const result = await handleUpload({
        body,
        request: req,
        onBeforeGenerateToken: async (requested) => {
          // Checked again, against what the SDK actually parsed. Cheap, and it
          // means the guarantee does not rest on the two agreeing.
          if (!isOwnArtifactPathname(requested, owner.id)) {
            throw new Error(FORBIDDEN_PATHNAME);
          }
          return {
            allowedContentTypes: ALLOWED_UPLOAD_CONTENT_TYPES,
            maximumSizeInBytes: MAX_ARTIFACT_BYTES,
            addRandomSuffix: true,
            validUntil: Date.now() + TOKEN_TTL_MS,
            tokenPayload: JSON.stringify({ deviceId: owner.id, fleetId: owner.fleetId }),
          };
        },
      });
      return NextResponse.json(result);
    } catch {
      // A Blob-side failure. Say nothing about it — the message can carry store
      // detail the caller has no business seeing (CP §4).
      return NextResponse.json({ error: 'Could not issue an upload token' }, { status: 400 });
    }
  }

  try {
    const result = await handleUpload({
      body,
      request: req,
      // Unreachable for a completion event, but the option is required.
      onBeforeGenerateToken: async () => {
        throw new Error(FORBIDDEN_PATHNAME);
      },
    });
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: 'Could not process the upload event' }, { status: 400 });
  }
}
