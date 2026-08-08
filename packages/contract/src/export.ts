/**
 * `export.ts` — the export vocabulary, owned once.
 *
 * Three consumers need the same words: the web app builds a zip and a source
 * registry, `packages/dossier-kit` writes the same four files on device, and
 * the download routes name the same artifacts. Two of those are in different
 * languages, which is exactly the case CP §6.10 says a shared package exists
 * for — and this repo has paid for the alternative twice, with two device
 * models (a real duplicate-key reproduction) and two `RunTier` definitions that
 * broke this barrel at the Wave 3 merge.
 *
 * `ARTIFACT_KINDS` lived in `apps/web/lib/reports/artifacts.ts` until this
 * feature needed it in Swift. It MOVED here rather than being copied; that file
 * now re-exports it, so every existing call site is unchanged and there is
 * still one definition in the product.
 *
 * Nothing here imports anything but zod, and nothing here touches a filesystem,
 * a network or a clock — every function is pure so the Swift twin can be pinned
 * to it by `export.fixtures.json` rather than by review.
 */

import { z } from 'zod';

// ── the artifacts ────────────────────────────────────────────────────────────

export const ARTIFACT_KINDS = ['source', 'distilled', 'html'] as const;
export const artifactKindSchema = z.enum(ARTIFACT_KINDS);
/** The three files a published report is made of. There is no fourth. */
export type ArtifactKind = z.infer<typeof artifactKindSchema>;

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === 'string' && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

// ── the bundle ───────────────────────────────────────────────────────────────

/**
 * The registry is the fourth entry and it is the one that is not a stored blob.
 * It is rendered from the report row by `renderSourceRegistry` below, which is
 * why the bundle's vocabulary is wider than the artifacts'.
 */
export const BUNDLE_ENTRIES = ['html', 'source', 'distilled', 'sources'] as const;
export type BundleEntry = (typeof BUNDLE_ENTRIES)[number];

const ENTRY_FILENAME: Record<BundleEntry, string> = {
  html: 'report.html',
  source: 'source.md',
  distilled: 'distilled.md',
  sources: 'sources.md',
};

export function bundleEntryFilename(entry: BundleEntry): string {
  return ENTRY_FILENAME[entry];
}

/**
 * The slug alphabet, duplicated from `apps/web/lib/reports/slug.ts` on purpose.
 *
 * That module mints slugs with `node:crypto` and cannot be imported by a
 * platform-neutral package — but the shape it mints is a wire fact, and the
 * functions below interpolate a slug into a filename that reaches a
 * `Content-Disposition` header. So the shape is asserted here rather than
 * assumed, and `slugShapeMatches` is checked against the minting module by that
 * app's own test.
 */
const SLUG_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export function isBundleSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_PATTERN.test(value);
}

/**
 * Every entry sits under one directory so unzipping into a repo does not
 * scatter four files across the working directory.
 *
 * Throws rather than sanitising, matching `downloadFilename`'s existing stance
 * in `apps/web`: a caller that reached here with a bad slug has a bug upstream,
 * and a quietly-corrected filename would hide it.
 */
export function bundleDirectory(slug: string): string {
  if (!isBundleSlug(slug)) throw new Error('bundleDirectory: slug failed the slug guard');
  return `dossier-${slug}`;
}

export function bundleFilename(slug: string): string {
  return `${bundleDirectory(slug)}.zip`;
}

export function bundleEntryPath(slug: string, entry: BundleEntry): string {
  return `${bundleDirectory(slug)}/${bundleEntryFilename(entry)}`;
}

// ── the recipient ────────────────────────────────────────────────────────────

declare const ownAddressBrand: unique symbol;

/**
 * An address that was read off an authenticated record.
 *
 * The brief's binding constraint is that emailing goes only to the
 * authenticated user's own address and never to one supplied in the request. A
 * `to: string` parameter with a comment above it is the version of that rule
 * which survives until the first refactor, so the send function does not take a
 * string: it takes this, and **no string is assignable to it**.
 *
 * Two constructors below and no third. Neither takes a bare string, so the
 * accidental path — threading a request field into `to:` — does not compile.
 *
 * The honest limit, stated rather than overclaimed: a brand is not a capability,
 * and an author who writes `as unknown as ExportRecipient` defeats it. What it
 * buys is that every construction site is one of two greppable names, which
 * `export.test.ts` asserts by name and the web suite asserts by call site.
 */
export type ExportRecipient = {
  readonly address: string;
  readonly provenance: RecipientProvenance;
  readonly [ownAddressBrand]: true;
};

export const RECIPIENT_PROVENANCES = ['session', 'claimed-account'] as const;
/**
 * Which authenticated record the address came from. Carried onto the recipient
 * rather than discarded, so a delivery result can say which identity it
 * answered — a device's owning account and a browser session are different
 * facts and a support question about "who did this go to" needs both.
 */
export type RecipientProvenance = (typeof RECIPIENT_PROVENANCES)[number];

/**
 * Blank, whitespace-only and address-less records yield `null` rather than a
 * recipient carrying an empty string. A send to `''` is a provider error at
 * best and a silent no-op at worst; both read as success to a caller that only
 * checked for a thrown exception.
 */
function brand(address: unknown, provenance: RecipientProvenance): ExportRecipient | null {
  if (typeof address !== 'string') return null;
  const trimmed = address.trim();
  if (trimmed.length === 0) return null;
  return { address: trimmed, provenance } as ExportRecipient;
}

/** The signed-in browser's own address, from a verified session. */
export function recipientFromSession(session: { readonly email: string }): ExportRecipient | null {
  return brand(session.email, 'session');
}

/**
 * The address of the account that has claimed the device's fleet.
 *
 * Optional and nullable on purpose: a fleet no account has claimed has no
 * address, and that case must reach the caller as "there was nobody to send
 * to" rather than as a delivered send. `deliverBudgetNotice` established the
 * same shape for the same reason.
 */
export function recipientFromAccount(
  account: { readonly email?: string | null } | null | undefined,
): ExportRecipient | null {
  return brand(account?.email, 'claimed-account');
}

// ── the source registry ──────────────────────────────────────────────────────

export const registrySourceSchema = z.object({
  n: z.number().int().min(1),
  label: z.string().max(200),
  kind: z.string().max(60),
  live: z.boolean(),
});
export type RegistrySource = z.infer<typeof registrySourceSchema>;

export type SourceRegistryInput = {
  slug: string;
  title: string;
  summary: string;
  publishedAt: Date;
  /** Independent registrable domains. Stated FIRST — see the header below. */
  domainCount: number;
  sourceCount: number;
  panel: readonly string[];
  /** Null when no dereference pass ever ran. Rendered only when it is real. */
  citationsCheckedAt: Date | null;
  sources: readonly RegistrySource[];
  /** The report's public URL, so the file points back at what it came from. */
  url: string;
};

/**
 * The sentence carried verbatim from the published page and from DESIGN.md §9.
 *
 * A registry that quietly dropped it would be the first place it was dropped:
 * the file outlives the page it was exported from, and a reader with the file
 * and not the page has only this line telling them what "Live" is worth.
 */
export const LIVE_CAVEAT =
  '“Live” means the URL resolves — not that the source supports the claim.';

/**
 * DESIGN.md §9's second honesty rule, made a sentence in the artifact rather
 * than an assumption about the reader.
 */
export const CORROBORATION_NOTE =
  'Support is counted in independent registrable domains, never in how many backends agreed.';

const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;
const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

/**
 * Dates are formatted from an explicit table rather than via
 * `toLocaleDateString('en-GB', …)`.
 *
 * The page uses the locale API and is right to — it renders in one runtime.
 * This function has a Swift twin whose output must match byte for byte, and
 * ICU's locale data is versioned independently in each runtime. A table cannot
 * drift under an OS update; `en-GB` long-form can.
 */
export function formatLongDateUTC(date: Date): string {
  return `${date.getUTCDate()} ${MONTHS_LONG[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function formatShortDateUTC(date: Date): string {
  return `${date.getUTCDate()} ${MONTHS_SHORT[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/**
 * Collapse whitespace and escape the two characters that would break a markdown
 * table row.
 *
 * "Whitespace" here is the six ASCII control-and-space characters and nothing
 * else. JavaScript's `\s` and Swift's `isWhitespace` disagree about U+00A0,
 * U+2028 and the Ogham space mark, and a definition the two runtimes disagree
 * about cannot be pinned by a fixture. A non-breaking space inside a source
 * label therefore survives verbatim, which is the correct outcome anyway.
 */
export function registryCell(text: string): string {
  let collapsed = '';
  let pendingSpace = false;
  for (const ch of text) {
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      if (collapsed.length > 0) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      collapsed += ' ';
      pendingSpace = false;
    }
    collapsed += ch === '\\' ? '\\\\' : ch === '|' ? '\\|' : ch;
  }
  return collapsed;
}

/** Two digits, matching the page's `padStart(2, '0')` on the citation numeral. */
function citationNumeral(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * The fourth file in the bundle, rendered from the report row.
 *
 * Deterministic: no clock, no locale, `\n` line endings, and a trailing
 * newline. Byte-identical to `DossierKit.ReportExport.sourceRegistry` and
 * pinned to it by `export.fixtures.json`. That matters because a user who
 * exports the same report from the phone and from the web and gets two
 * different registries has been told two different things about one body of
 * evidence.
 */
export function renderSourceRegistry(input: SourceRegistryInput): string {
  const lines: string[] = [];

  lines.push(`# Sources — ${registryCell(input.title)}`);
  lines.push('');
  lines.push(registryCell(input.summary));
  lines.push('');
  lines.push(`- Report: ${input.url}`);
  lines.push(`- Published: ${formatLongDateUTC(input.publishedAt)}`);
  // Domains BEFORE sources, deliberately. The independent-domain count is the
  // one that means something; leading with the raw source count invites the
  // reading DESIGN.md §9 exists to prevent.
  lines.push(`- Independent domains: ${input.domainCount}`);
  lines.push(`- Sources: ${input.sourceCount}`);
  lines.push(
    `- Panel: ${
      input.panel.length > 0 ? input.panel.map((p) => registryCell(p)).join(', ') : 'not recorded'
    }`,
  );
  lines.push('');
  lines.push(CORROBORATION_NOTE);
  if (input.citationsCheckedAt !== null) {
    lines.push(
      `Every citation was dereferenced on ${formatShortDateUTC(input.citationsCheckedAt)}.`,
    );
  }
  lines.push(LIVE_CAVEAT);
  lines.push('');

  if (input.sources.length === 0) {
    // Not an empty table. A registry with no rows and a header reads as a
    // rendering failure; a sentence reads as a fact about the report.
    lines.push('No source registry was published with this report.');
    lines.push('');
    return lines.join('\n');
  }

  lines.push('| # | Source | Kind | Resolves |');
  lines.push('|---|---|---|---|');
  for (const source of input.sources) {
    lines.push(
      `| ${citationNumeral(source.n)} | ${registryCell(source.label)} | ${registryCell(
        source.kind,
      )} | ${source.live ? 'Live' : 'Not checked'} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}
