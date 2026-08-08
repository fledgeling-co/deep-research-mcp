import 'server-only';
import { Resend } from 'resend';
import type { ReportOwner } from '@dossier/contract';
import {
  bundleEntryPath,
  bundleFilename,
  renderSourceRegistry,
  type ArtifactKind,
  type ExportRecipient,
} from '@dossier/contract';
import { ReportExportEmail } from '@/emails/report-export';
import { fetchArtifactBytes } from './blob';
import { loadReportForBundle, reportPublicUrl, type PublicReport } from './store';
import { writeZip, type ZipEntry } from './zip';

/**
 * The export bundle: one archive, one send, one path.
 *
 * Two routes call this — a browser form POST from the published page and a
 * device-credential JSON POST from the native clients. They differ in who they
 * authenticate and whose address they resolve, and in nothing else. Everything
 * below the recipient is the same code, because a bundle route that answered
 * "is this report readable" differently from the page it is printed on is the
 * split-brain `availabilityOf` exists to prevent (CP §4 A01).
 */

/**
 * The archive ceiling, well under Resend's own message limit.
 *
 * Three artifacts are capped at 16 MiB each on upload, so an archive can in
 * principle exceed what any mail provider will carry. Refusing with a stated
 * reason is the honest outcome; discovering it as a provider error after the
 * user was told "sent" is not.
 */
export const MAX_BUNDLE_BYTES = 20 * 1024 * 1024;

export type BundleFailure = 'missing' | 'revoked' | 'expired' | 'unfetchable' | 'too-large';

export type ReportBundle = {
  report: PublicReport;
  filename: string;
  zip: Buffer;
  /** The four entry paths, in archive order — what the email says is inside. */
  entries: string[];
  url: string;
};

export type BundleResult = { ok: true; bundle: ReportBundle } | { ok: false; reason: BundleFailure };

/**
 * Fetch the three stored artifacts, render the fourth, and zip all four.
 *
 * `owner`, when given, is scoped into the query — see `loadReportForBundle`.
 */
export async function buildReportBundle(
  slug: string,
  now: Date,
  owner?: ReportOwner,
): Promise<BundleResult> {
  const loaded = await loadReportForBundle(slug, now, owner);
  if (!loaded) return { ok: false, reason: 'missing' };

  if (!loaded.availability.readable) {
    return { ok: false, reason: loaded.availability.state === 'revoked' ? 'revoked' : 'expired' };
  }

  const { report } = loaded;
  const url = reportPublicUrl(report.slug);

  const artifacts = await fetchArtifacts(loaded.urls);
  // A partial archive is worse than no archive: a reader who unzips three of
  // four files has no way to know the fourth was ever meant to be there.
  if (artifacts === null) return { ok: false, reason: 'unfetchable' };

  const registry = renderSourceRegistry({
    slug: report.slug,
    title: report.title,
    summary: report.summary,
    publishedAt: report.publishedAt,
    domainCount: report.domainCount,
    sourceCount: report.sourceCount,
    panel: report.panel,
    citationsCheckedAt: report.citationsCheckedAt,
    sources: report.sources,
    url,
  });

  // Archive order is reading order: the report first, its sources last.
  const entries: ZipEntry[] = [
    { name: bundleEntryPath(report.slug, 'html'), bytes: artifacts.html },
    { name: bundleEntryPath(report.slug, 'source'), bytes: artifacts.source },
    { name: bundleEntryPath(report.slug, 'distilled'), bytes: artifacts.distilled },
    { name: bundleEntryPath(report.slug, 'sources'), bytes: new TextEncoder().encode(registry) },
  ];

  const zip = await writeZip(entries, { modifiedAt: report.publishedAt });
  if (zip.length > MAX_BUNDLE_BYTES) return { ok: false, reason: 'too-large' };

  return {
    ok: true,
    bundle: {
      report,
      filename: bundleFilename(report.slug),
      zip,
      entries: entries.map((entry) => entry.name),
      url,
    },
  };
}

/**
 * All three or none.
 *
 * Written as three narrowed constants rather than a loop over `ARTIFACT_KINDS`
 * accumulating into a partial record: the loop needs an `as` to hand the result
 * on, and CP §1 is right that the cast is the bug. The `Record<ArtifactKind,
 * …>` return type still fails to compile if a fourth kind is ever added, which
 * is the check the loop was there for.
 */
async function fetchArtifacts(
  urls: Record<ArtifactKind, string | null>,
): Promise<Record<ArtifactKind, Uint8Array> | null> {
  const source = urls.source === null ? null : await fetchArtifactBytes(urls.source);
  const distilled = urls.distilled === null ? null : await fetchArtifactBytes(urls.distilled);
  const html = urls.html === null ? null : await fetchArtifactBytes(urls.html);
  if (source === null || distilled === null || html === null) return null;
  return { source, distilled, html };
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export type SendResult = { ok: true } | { ok: false; reason: 'provider-error' };

function resend(): Resend {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  return new Resend(key);
}

const from = () => process.env.RESEND_FROM_EMAIL ?? 'Dossier <onboarding@resend.dev>';

/**
 * Send the archive.
 *
 * **`recipient` is an `ExportRecipient`, not a string.** The brief's binding
 * constraint is that this goes only to the authenticated user's own address,
 * and the only two constructors for that type take an authenticated record —
 * so the accidental path, threading a request field into `to:`, does not
 * compile. See `@dossier/contract`'s `export.ts` for the rule and for the
 * honest limit on what a brand can promise.
 */
export async function sendReportBundle({
  bundle,
  recipient,
}: {
  bundle: ReportBundle;
  recipient: ExportRecipient;
}): Promise<SendResult> {
  // The client is built OUTSIDE the try on purpose. A missing `RESEND_API_KEY`
  // is our misconfiguration, not a provider outage, and BP §6.8 wants that
  // failing loudly rather than being reported to a reader as "try again in a
  // moment" for ever. Only the send itself is caught.
  const client = resend();
  try {
    await client.emails.send({
      from: from(),
      to: recipient.address,
      subject: `${bundle.report.title} — Dossier report`,
      react: ReportExportEmail({
        title: bundle.report.title,
        summary: bundle.report.summary,
        reportUrl: bundle.url,
        filename: bundle.filename,
        domainCount: bundle.report.domainCount,
        sourceCount: bundle.report.sourceCount,
      }),
      attachments: [{ filename: bundle.filename, content: bundle.zip }],
    });
    return { ok: true };
  } catch {
    // The caller renders "we could not send it just now" and the reader retries.
    // Reporting success on a provider failure is the shape that makes a delivery
    // system indistinguishable from one that works — the same reason
    // `deliverBudgetNotice` reports `unaddressable` rather than swallowing it.
    return { ok: false, reason: 'provider-error' };
  }
}
