import { expect, it, afterAll } from 'vitest';
import { del, put } from '@vercel/blob';
import { describeBlob } from '@/test/credential-gates';
import { fetchArtifactBytes, fetchArtifactText, isBlobUrl, verifyBlob } from './blob';

/**
 * The real Blob round trip: `put` → `verifyBlob` → `fetchArtifactText`.
 *
 * This is the half of the 200-render hole that genuinely needs a credential.
 * `route.test.ts` covers everything either side of it with no token at all;
 * what is left is the claim that our own store answers `head` for a URL we
 * uploaded, and that the bytes come back unchanged.
 *
 * **`DOS-reports` rejected a test-only bypass of the SSRF guard, and it was
 * right to.** `isBlobUrl` is what stops `fetchArtifact` becoming a request
 * forwarder for any URL a publisher submits (CP §4 A10), and a guard with a
 * documented hole in it is not a guard. So this suite does the only other
 * thing available: it uses a real store, and skips out loud when there is not
 * one.
 *
 * Uploaded blobs are deleted in `afterAll`. A public Vercel Blob URL is
 * permanent and cannot be withdrawn, so a test that left them behind would be
 * publishing test fixtures to a public host forever.
 */

const uploaded: string[] = [];

afterAll(async () => {
  if (uploaded.length === 0) return;
  await del(uploaded).catch(() => undefined);
});

describeBlob('the Blob round trip', () => {
  it('accepts a URL from our own store as a blob URL', async () => {
    const blob = await put(`dossier-test/${crypto.randomUUID()}.md`, '# hello\n', {
      access: 'public',
      contentType: 'text/markdown',
      addRandomSuffix: false,
    });
    uploaded.push(blob.url);
    expect(isBlobUrl(blob.url)).toBe(true);
  });

  it('verifies a blob and returns the store’s own metadata, not the caller’s', async () => {
    const body = '# Findings\n\nQdrant states an in-memory ceiling.\n';
    const blob = await put(`dossier-test/${crypto.randomUUID()}.md`, body, {
      access: 'public',
      contentType: 'text/markdown',
      addRandomSuffix: false,
    });
    uploaded.push(blob.url);

    const verified = await verifyBlob(blob.url);
    expect(verified).not.toBeNull();
    expect(verified?.size).toBe(Buffer.byteLength(body));
    expect(verified?.url).toBe(blob.url);
  });

  it('reads the distilled markdown back byte for byte', async () => {
    const body = '# Findings\n\nA line with a Unicode dash — and a trailing newline.\n';
    const blob = await put(`dossier-test/${crypto.randomUUID()}.md`, body, {
      access: 'public',
      contentType: 'text/markdown',
      addRandomSuffix: false,
    });
    uploaded.push(blob.url);

    expect(await fetchArtifactText(blob.url)).toBe(body);
    expect(await fetchArtifactBytes(blob.url)).toEqual(new Uint8Array(Buffer.from(body)));
  });

  /**
   * The guard, against the live store. A URL that is not ours does not verify
   * even when it resolves — `head` runs against OUR store with OUR token.
   */
  it('refuses a URL that is not in our store', async () => {
    expect(await verifyBlob('https://example.com/report.md')).toBeNull();
    expect(await verifyBlob('https://evil.com/?x=.blob.vercel-storage.com')).toBeNull();
    expect(
      await verifyBlob('https://other-store.public.blob.vercel-storage.com/nope.md'),
    ).toBeNull();
  });
});
