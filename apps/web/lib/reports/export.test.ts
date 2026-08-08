import { randomBytes } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicReport } from './store';

// The two IO boundaries are mocked and nothing else is: Mongo and Blob stay out
// of the hermetic suite (BP §15, and this app's vitest config says so), while
// what the archive actually CONTAINS is exactly the assertion AC1 makes and is
// pure once those two are supplied. Mocking the boundary is not the
// "mocks testing mocks" CP §5 warns about; mocking the zip writer would be.

const loadReportForBundle = vi.fn();
const fetchArtifactBytes = vi.fn();
const send = vi.fn();

vi.mock('./store', () => ({
  loadReportForBundle: (...args: unknown[]) => loadReportForBundle(...args),
  reportPublicUrl: (slug: string) => `https://dossier.example/r/${slug}`,
}));

vi.mock('./blob', () => ({
  fetchArtifactBytes: (...args: unknown[]) => fetchArtifactBytes(...args),
}));

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: (...args: unknown[]) => send(...args) };
  },
}));

// The send path builds its Resend client outside its try, so a missing key is
// a thrown misconfiguration rather than a reported provider outage. The suite
// therefore has to supply one.
process.env.RESEND_API_KEY = 'test-key-not-a-real-one';

const { buildReportBundle, sendReportBundle, MAX_BUNDLE_BYTES } = await import('./export');

const SLUG = '8fe3a686aBcDeFgHiJkLmN';

const report: PublicReport = {
  slug: SLUG,
  title: 'Vector DB memory claims, vendor by vendor',
  summary: 'Five vendors publish memory figures at 10M vectors; two are corroborated.',
  panel: ['gemini', 'perplexity'],
  sourceCount: 3,
  domainCount: 23,
  citationsCheckedAt: new Date('2026-08-08T22:40:00Z'),
  sources: [
    { n: 4, label: 'ANN-benchmarks', kind: 'benchmark', live: true },
    { n: 7, label: 'Vendor documentation', kind: 'Primary · self', live: false },
    { n: 11, label: 'VLDB 2025', kind: 'academic', live: true },
  ],
  status: 'published',
  publishedAt: new Date('2026-08-08T09:15:00Z'),
  revokedAt: null,
  expiresAt: null,
};

const readable = {
  report,
  availability: { state: 'published' as const, status: 200 as const, readable: true },
  urls: {
    source: 'https://x.blob.vercel-storage.com/source.md',
    distilled: 'https://x.blob.vercel-storage.com/distilled.md',
    html: 'https://x.blob.vercel-storage.com/report.html',
  },
};

const bytesFor = (url: string) => new TextEncoder().encode(`bytes of ${url}`);

/** Read the archive back without trusting the writer's own bookkeeping. */
function entriesOf(zip: Buffer): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  let offset = 0;
  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const method = zip.readUInt16LE(offset + 8);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const raw = zip.subarray(dataStart, dataStart + compressedSize);
    out.push({
      name: zip.subarray(nameStart, nameStart + nameLength).toString('utf8'),
      text: (method === 8 ? inflateRawSync(raw) : Buffer.from(raw)).toString('utf8'),
    });
    offset = dataStart + compressedSize;
  }
  return out;
}

beforeEach(() => {
  loadReportForBundle.mockReset();
  fetchArtifactBytes.mockReset();
  send.mockReset();
  fetchArtifactBytes.mockImplementation(async (url: string) => bytesFor(url));
});

describe('buildReportBundle', () => {
  it('puts exactly four entries under one directory, in reading order (AC1)', async () => {
    loadReportForBundle.mockResolvedValue(readable);
    const result = await buildReportBundle(SLUG, new Date('2026-08-09T00:00:00Z'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const entries = entriesOf(result.bundle.zip);
    expect(entries.map((e) => e.name)).toEqual([
      `dossier-${SLUG}/report.html`,
      `dossier-${SLUG}/source.md`,
      `dossier-${SLUG}/distilled.md`,
      `dossier-${SLUG}/sources.md`,
    ]);
    expect(result.bundle.filename).toBe(`dossier-${SLUG}.zip`);
  });

  it('stores each artifact byte for byte, not a re-encoding of it', async () => {
    loadReportForBundle.mockResolvedValue(readable);
    const result = await buildReportBundle(SLUG, new Date());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const entries = entriesOf(result.bundle.zip);
    expect(entries[0]?.text).toBe('bytes of https://x.blob.vercel-storage.com/report.html');
    expect(entries[1]?.text).toBe('bytes of https://x.blob.vercel-storage.com/source.md');
    expect(entries[2]?.text).toBe('bytes of https://x.blob.vercel-storage.com/distilled.md');
  });

  it('renders the source registry as the fourth entry, with both honesty sentences', async () => {
    loadReportForBundle.mockResolvedValue(readable);
    const result = await buildReportBundle(SLUG, new Date());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const registry = entriesOf(result.bundle.zip)[3]?.text ?? '';
    expect(registry).toContain('# Sources — Vector DB memory claims, vendor by vendor');
    expect(registry).toContain('- Independent domains: 23');
    expect(registry).toContain(
      'Support is counted in independent registrable domains, never in how many backends agreed.',
    );
    expect(registry).toContain('“Live” means the URL resolves — not that the source supports the claim.');
    expect(registry).toContain('| 04 | ANN-benchmarks | benchmark | Live |');
    // The domain count leads. DESIGN.md §9.
    expect(registry.indexOf('- Independent domains:')).toBeLessThan(registry.indexOf('- Sources:'));
  });

  it('refuses a revoked report and an expired one, by their own names (AC3)', async () => {
    loadReportForBundle.mockResolvedValue({
      report: { ...report, status: 'revoked', revokedAt: new Date() },
      availability: { state: 'revoked', status: 410, readable: false },
      urls: { source: null, distilled: null, html: null },
    });
    await expect(buildReportBundle(SLUG, new Date())).resolves.toEqual({
      ok: false,
      reason: 'revoked',
    });

    loadReportForBundle.mockResolvedValue({
      report,
      availability: { state: 'expired', status: 410, readable: false },
      urls: { source: null, distilled: null, html: null },
    });
    await expect(buildReportBundle(SLUG, new Date())).resolves.toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('reports a missing report rather than an empty archive', async () => {
    loadReportForBundle.mockResolvedValue(null);
    await expect(buildReportBundle(SLUG, new Date())).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it('refuses the whole bundle when one artifact will not fetch', async () => {
    // Three of four files is worse than none: a reader has no way to know the
    // fourth was ever meant to be there.
    loadReportForBundle.mockResolvedValue(readable);
    fetchArtifactBytes.mockImplementation(async (url: string) =>
      url.endsWith('distilled.md') ? null : bytesFor(url),
    );
    await expect(buildReportBundle(SLUG, new Date())).resolves.toEqual({
      ok: false,
      reason: 'unfetchable',
    });
  });

  it('scopes the owner into the load when one is given', async () => {
    loadReportForBundle.mockResolvedValue(readable);
    const owner = { id: 'dev_abc', fleetId: 'flt_abc' };
    const now = new Date('2026-08-09T00:00:00Z');
    await buildReportBundle(SLUG, now, owner);
    expect(loadReportForBundle).toHaveBeenCalledWith(SLUG, now, owner);
  });

  it('refuses an archive over the mail ceiling rather than letting the provider reject it', async () => {
    loadReportForBundle.mockResolvedValue(readable);
    // CSPRNG bytes, because deflate crushed the arithmetic sequence the first
    // version of this test used. Three artifacts of 7 MiB clear the 20 MiB
    // ceiling once the fourth entry is added.
    const huge = new Uint8Array(randomBytes(7 * 1024 * 1024));
    expect(huge.length * 3).toBeGreaterThan(MAX_BUNDLE_BYTES);
    fetchArtifactBytes.mockImplementation(async () => huge);
    await expect(buildReportBundle(SLUG, new Date())).resolves.toEqual({
      ok: false,
      reason: 'too-large',
    });
  }, 30_000);

  it("stamps entries with the report's own publication instant, so a rebuild is identical", async () => {
    loadReportForBundle.mockResolvedValue(readable);
    const first = await buildReportBundle(SLUG, new Date('2026-08-09T00:00:00Z'));
    const second = await buildReportBundle(SLUG, new Date('2027-01-01T00:00:00Z'));
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.bundle.zip.equals(second.bundle.zip)).toBe(true);
  });
});

describe('sendReportBundle', () => {
  const bundle = {
    report,
    filename: `dossier-${SLUG}.zip`,
    zip: Buffer.from('archive'),
    entries: [],
    url: `https://dossier.example/r/${SLUG}`,
  };

  it("sends to the recipient's own address, with the archive attached", async () => {
    const { recipientFromSession } = await import('@dossier/contract');
    const recipient = recipientFromSession({ email: 'reader@example.com' });
    expect(recipient).not.toBeNull();
    if (!recipient) return;

    send.mockResolvedValue({ data: { id: 'x' } });
    await expect(sendReportBundle({ bundle, recipient })).resolves.toEqual({ ok: true });

    const call = send.mock.calls[0]?.[0] as {
      to: string;
      attachments: { filename: string; content: Buffer }[];
    };
    expect(call.to).toBe('reader@example.com');
    expect(call.attachments).toHaveLength(1);
    expect(call.attachments[0]?.filename).toBe(`dossier-${SLUG}.zip`);
  });

  it('reports a provider failure rather than claiming it sent', async () => {
    const { recipientFromAccount } = await import('@dossier/contract');
    const recipient = recipientFromAccount({ email: 'owner@example.com' });
    if (!recipient) return;

    send.mockRejectedValue(new Error('resend is down'));
    await expect(sendReportBundle({ bundle, recipient })).resolves.toEqual({
      ok: false,
      reason: 'provider-error',
    });
  });
});
