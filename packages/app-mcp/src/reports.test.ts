import { describe, expect, it } from 'vitest';
import { CLOUD_URL_VAR, CREDENTIAL_VAR, loadConfig } from './config.js';
import { DossierClient, type FetchLike } from './client.js';
import {
  ARTIFACT_KINDS,
  BadSlugError,
  DEFAULT_MAX_CHARS,
  MARKDOWN_KINDS,
  SLUG_LENGTH,
  artifactPath,
  artifactsFor,
  availabilityOf,
  getReport,
  isReportsFailure,
  listReports,
  readReportFile,
  reportSchema,
  reportSlug,
} from './reports.js';

const SLUG = 'aBcD1234eFgH5678iJkL90';
const OTHER = 'zYxW9876vUtS5432rQpO10';

function harness(handler: (url: string) => Response): {
  client: DossierClient;
  urls: string[];
} {
  const urls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    urls.push(url);
    return handler(url);
  };
  const config = loadConfig({
    [CLOUD_URL_VAR]: 'http://localhost:3100',
    [CREDENTIAL_VAR]: 'cred_0123456789abcdefghijklmnop',
  });
  return { client: new DossierClient(config, fetchImpl), urls };
}

const aReport = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  slug: SLUG,
  title: 'Vector DB memory claims, vendor by vendor',
  summary: 'Six vendors claim in-memory 10M vectors; two publish the RAM figure.',
  panel: ['gemini', 'claude-cli'],
  sourceCount: 41,
  domainCount: 23,
  citationsCheckedAt: '2026-08-08T14:09:00.000Z',
  sources: [{ n: 1, label: 'pgvector docs', kind: 'primary', live: true }],
  status: 'published',
  publishedAt: '2026-08-08T14:20:00.000Z',
  revokedAt: null,
  expiresAt: null,
  url: 'https://dossier.fledgeling.app/r/aBcD1234eFgH5678iJkL90',
  ...over,
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('reportSlug', () => {
  it('pins the length apps/web mints', () => {
    expect(SLUG_LENGTH).toBe(22);
    expect(SLUG).toHaveLength(SLUG_LENGTH);
    expect(reportSlug(SLUG)).toBe(SLUG);
    expect(reportSlug(`  ${SLUG}  `)).toBe(SLUG);
  });

  it.each(['8fe3a686', '', `${SLUG}x`, '../../../etc/passwd', 'aBcD1234eFgH5678iJk/90'])(
    'refuses %s with a sentence naming the shape',
    (bad) => {
      expect(() => reportSlug(bad)).toThrow(BadSlugError);
      expect(() => reportSlug(bad)).toThrow(/22 characters/);
    },
  );
});

describe('artifacts', () => {
  it('lists three artifacts as three distinct entries', () => {
    const { client } = harness(() => json({}));
    const entries = artifactsFor(client, SLUG);
    expect(entries.map((e) => e.kind)).toEqual([...ARTIFACT_KINDS]);
    expect(new Set(entries.map((e) => e.downloadUrl)).size).toBe(3);
  });

  it('gives each MD file its own filename, type and URL', () => {
    const { client } = harness(() => json({}));
    const entries = artifactsFor(client, SLUG);
    const md = entries.filter((e) => e.readableAsText);
    expect(md.map((e) => e.kind)).toEqual([...MARKDOWN_KINDS]);
    expect(md.map((e) => e.filename)).toEqual([`${SLUG}-source.md`, `${SLUG}-distilled.md`]);
    expect(md.every((e) => e.contentType === 'text/markdown; charset=utf-8')).toBe(true);
    expect(md[0]?.downloadUrl).toBe(`http://localhost:3100/r/${SLUG}/download/source`);
  });

  it('lists the HTML report but does not offer it as text, and says why', () => {
    const { client } = harness(() => json({}));
    const html = artifactsFor(client, SLUG).find((e) => e.kind === 'html');
    expect(html?.readableAsText).toBe(false);
    expect(html?.note).toMatch(/untrusted/);
    expect(html?.filename).toBe(`${SLUG}.html`);
  });

  it('refuses to build a path from a bad slug', () => {
    expect(() => artifactPath('nope', 'source')).toThrow(BadSlugError);
  });
});

describe('listReports and getReport', () => {
  it('reads the device list from the cloud origin', async () => {
    const { client, urls } = harness(() => json({ reports: [aReport()] }));
    const reports = await listReports(client);
    expect(urls[0]).toBe('http://localhost:3100/api/reports');
    if (isReportsFailure(reports)) throw new Error(reports.message);
    expect(reports[0]?.slug).toBe(SLUG);
    expect(reports[0]?.publishedAt).toBeInstanceOf(Date);
    expect(reports[0]?.citationsCheckedAt).toBeInstanceOf(Date);
  });

  it('finds one report in the device list', async () => {
    const { client } = harness(() => json({ reports: [aReport({ slug: OTHER }), aReport()] }));
    const report = await getReport(client, SLUG);
    if (isReportsFailure(report)) throw new Error(report.message);
    expect(report.slug).toBe(SLUG);
  });

  it('says what to do when the report belongs to another device', async () => {
    const { client } = harness(() => json({ reports: [aReport({ slug: OTHER })] }));
    const result = await getReport(client, SLUG);
    expect(isReportsFailure(result)).toBe(true);
    if (!isReportsFailure(result)) return;
    expect(result.message).toMatch(/list_reports/);
    expect(result.message).toMatch(/read_report_file/);
  });

  it('reports an unreadable list by field path, never by value (CP §1)', async () => {
    const { client } = harness(() => json({ reports: [aReport({ title: 42, summary: 7 })] }));
    const result = await listReports(client);
    expect(isReportsFailure(result)).toBe(true);
    if (!isReportsFailure(result)) return;
    expect(result.message).toMatch(/reports\.0\.title/);
    expect(result.message).not.toMatch(/\b42\b/);
  });

  it('keeps the deployment-supplied share URL, which it never fetches', async () => {
    const { client, urls } = harness(() => json({ reports: [aReport()] }));
    const reports = await listReports(client);
    if (isReportsFailure(reports)) throw new Error(reports.message);
    // The publish host and the app host genuinely differ (REPORT_PUBLIC_BASE_URL).
    expect(reports[0]?.url).toBe(`https://dossier.fledgeling.app/r/${SLUG}`);
    // AC6: nothing on dossier.fledgeling.app was requested.
    expect(urls.every((u) => u.startsWith('http://localhost:3100'))).toBe(true);
  });

  // Found by this test: zod 4's `.url()` is a parseability check, not a scheme
  // check, and passed `javascript:alert(1)` cheerfully. CP §4 A03.
  it.each(['javascript:alert(1)', 'data:text/html,<script>x</script>', 'file:///etc/passwd', 'not a url'])(
    'refuses %s as a report url',
    (url) => {
      expect(reportSchema.safeParse(aReport({ url })).success).toBe(false);
    },
  );

  it.each(['https://dossier.fledgeling.app/r/x', 'http://localhost:3100/r/x'])(
    'accepts %s',
    (url) => {
      expect(reportSchema.safeParse(aReport({ url })).success).toBe(true);
    },
  );
});

describe('availabilityOf', () => {
  const now = new Date('2026-08-09T00:00:00.000Z');

  it('reads a live report as readable', () => {
    expect(availabilityOf(reportSchema.parse(aReport()), now)).toMatchObject({
      readable: true,
      state: 'published',
    });
  });

  // Mirrors apps/web: telling a reader "this expired" when a human pulled it is
  // the wrong sentence.
  it('puts revocation ahead of expiry even when both apply', () => {
    const both = reportSchema.parse(
      aReport({
        status: 'revoked',
        revokedAt: '2026-08-08T00:00:00.000Z',
        expiresAt: '2026-01-01T00:00:00.000Z',
      }),
    );
    expect(availabilityOf(both, now).state).toBe('revoked');
    expect(availabilityOf(both, now).reason).toMatch(/[Ww]ithdrawn/);
  });

  it('evaluates expiry at read time', () => {
    const expiring = reportSchema.parse(aReport({ expiresAt: '2026-08-09T00:00:01.000Z' }));
    expect(availabilityOf(expiring, now).readable).toBe(true);
    expect(availabilityOf(expiring, new Date('2026-08-10T00:00:00.000Z')).state).toBe('expired');
  });
});

describe('readReportFile', () => {
  const markdown = (text: string): Response =>
    new Response(text, { status: 200, headers: { 'content-type': 'text/markdown; charset=utf-8' } });

  it('fetches one file, from the configured origin', async () => {
    const { client, urls } = harness(() => markdown('# Findings\n\nSix vendors.\n'));
    const result = await readReportFile(client, SLUG, 'distilled');
    expect(urls).toEqual([`http://localhost:3100/r/${SLUG}/download/distilled`]);
    if (isReportsFailure(result)) throw new Error(result.message);
    expect(result.text).toBe('# Findings\n\nSix vendors.\n');
    expect(result.truncated).toBe(false);
    expect(result.truncationNote).toBeNull();
  });

  // AC8. A caller that does not know it was cut reasons about a report it has
  // only the beginning of.
  it('truncates at the ceiling and always says so', async () => {
    const body = 'x'.repeat(DEFAULT_MAX_CHARS + 500);
    const { client } = harness(() => markdown(body));
    const result = await readReportFile(client, SLUG, 'source');
    if (isReportsFailure(result)) throw new Error(result.message);
    expect(result.text).toHaveLength(DEFAULT_MAX_CHARS);
    expect(result.truncated).toBe(true);
    expect(result.totalChars).toBe(DEFAULT_MAX_CHARS + 500);
    expect(result.truncationNote).toMatch(/maxChars/);
  });

  it('clamps a caller-supplied ceiling at both ends', async () => {
    const { client } = harness(() => markdown('y'.repeat(500_000)));
    const tiny = await readReportFile(client, SLUG, 'source', 1);
    const huge = await readReportFile(client, SLUG, 'source', 10_000_000);
    if (isReportsFailure(tiny) || isReportsFailure(huge)) throw new Error('unexpected failure');
    expect(tiny.text).toHaveLength(1_000);
    expect(huge.text).toHaveLength(200_000);
  });

  it('reads 410 as withdrawn-or-expired without guessing which', async () => {
    const { client } = harness(() => new Response('<html>gone</html>', { status: 410 }));
    const result = await readReportFile(client, SLUG, 'source');
    expect(isReportsFailure(result)).toBe(true);
    if (!isReportsFailure(result)) return;
    expect(result.message).toMatch(/withdrawn/);
    expect(result.message).toMatch(/retention/);
  });

  it('reads 404 as no such published report', async () => {
    const { client } = harness(() => new Response('nope', { status: 404 }));
    const result = await readReportFile(client, SLUG, 'source');
    expect(isReportsFailure(result) && result.message).toMatch(/No report .* is published/);
  });

  it('refuses a malformed id before any request goes out', async () => {
    const { client, urls } = harness(() => markdown('never'));
    await expect(readReportFile(client, 'oops', 'source')).rejects.toThrow(BadSlugError);
    expect(urls).toEqual([]);
  });
});
