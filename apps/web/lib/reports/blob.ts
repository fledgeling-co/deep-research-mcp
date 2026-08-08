import 'server-only';
import { head } from '@vercel/blob';
import { MAX_ARTIFACT_BYTES } from './artifacts';

// Every byte that reaches a reader is proxied through the app, so this module is
// the only place the app talks to Blob storage for reads (spec A3). A Vercel
// Blob public URL is permanent and cannot be withdrawn; handing one to a reader
// would make revocation cosmetic — the page would 410 while the file stayed
// live for anyone who had saved the URL.

const BLOB_HOST_SUFFIX = '.blob.vercel-storage.com';

/**
 * Exact-suffix host check, not `includes`.
 *
 * `includes` would accept `evil.com/?x=.blob.vercel-storage.com`; parsing the
 * URL and testing the hostname's suffix cannot be tricked that way.
 */
export function isBlobUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.endsWith(BLOB_HOST_SUFFIX);
  } catch {
    return false;
  }
}

export type VerifiedBlob = {
  url: string;
  pathname: string;
  size: number;
  contentType: string;
};

/**
 * Confirm a blob exists in OUR store and return the store's own metadata.
 *
 * This is what closes the SSRF hole the register endpoint would otherwise open.
 * The publisher submits a URL; if we stored it unverified, `fetchArtifact`
 * would later fetch a client-controlled URL from inside our network and stream
 * the response back to a reader (CP §4 A10 — the "don't pipe an SSRF-vulnerable
 * fetch back to the user" case, exactly).
 *
 * So the client's claimed size and content type are discarded: `head` runs
 * against our own store with our own token, and what it returns is what we
 * persist. A URL for a blob in somebody else's store does not resolve here.
 */
export async function verifyBlob(url: string): Promise<VerifiedBlob | null> {
  if (!isBlobUrl(url)) return null;
  try {
    const meta = await head(url);
    if (meta.size > MAX_ARTIFACT_BYTES) return null;
    return {
      url: meta.url,
      pathname: meta.pathname,
      size: meta.size,
      contentType: meta.contentType,
    };
  } catch {
    // BlobNotFoundError, an access failure, or an unreachable store. Treat every
    // one as "this is not a blob we can vouch for" rather than distinguishing.
    return null;
  }
}

export type ArtifactBody = {
  body: ReadableStream<Uint8Array>;
  size: number | null;
};

/**
 * Fetch an artifact's bytes for proxying to a reader.
 *
 * The URL argument always comes from our own database, and every URL in the
 * database has been through `verifyBlob`. The host check runs again anyway: it
 * costs nothing and it means a future writer who persists a URL by another path
 * cannot turn this into a request forwarder.
 */
export async function fetchArtifact(url: string): Promise<ArtifactBody | null> {
  if (!isBlobUrl(url)) return null;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok || !res.body) return null;
  const length = res.headers.get('content-length');
  const size = length ? Number.parseInt(length, 10) : Number.NaN;
  return { body: res.body, size: Number.isFinite(size) ? size : null };
}

/** Read an artifact as text — the page renders the distilled markdown. */
export async function fetchArtifactText(url: string): Promise<string | null> {
  if (!isBlobUrl(url)) return null;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) return null;
  return res.text();
}

/**
 * Read an artifact as bytes — the export bundle stores each artifact in the
 * archive byte for byte.
 *
 * Bytes rather than text on purpose: a text round-trip normalises a BOM and
 * re-encodes anything the stored file expressed differently, and a zip entry
 * that is not the file the publisher uploaded is not the file they published.
 * The host check runs here for the same reason it runs in the two functions
 * above — this module is the only place the app fetches from Blob, and a future
 * writer who persists a URL by another path must not be able to turn any of
 * them into a request forwarder.
 */
export async function fetchArtifactBytes(url: string): Promise<Uint8Array | null> {
  if (!isBlobUrl(url)) return null;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) return null;
  return new Uint8Array(await res.arrayBuffer());
}
