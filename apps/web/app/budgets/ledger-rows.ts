import {
  META_SEPARATOR,
  formatLedgerAmount,
  formatLedgerSummary,
  ledgerAmountStyle,
  ledgerEntryId,
  ledgerMetaParts,
  type LedgerAmountStyle,
  type LedgerEntry,
  type LedgerEntryKind,
  type LedgerPage,
} from '@dossier/contract';

/**
 * Everything the ledger surface needs to decide, without a component in sight.
 *
 * Kept out of the `.tsx` for the same reason `budget-cards.ts` is: the rule
 * this screen exists to protect — **no row is ever a bare amount** — is then
 * asserted against a value rather than against a snapshot of markup, and it
 * cannot be satisfied by markup that merely happens to contain some text.
 *
 * Every string here comes from `@dossier/contract` and is mirrored in
 * `packages/dossier-kit`, so this file chooses nothing about wording. If it
 * did, the web and the Mac would drift the first time either was edited.
 */

export type LedgerRowView = {
  /**
   * The run id, or the purchase id. Taken from `ledgerEntryId` rather than read
   * off the entry, because the list now holds two kinds of row and reaching for
   * `entry.runId` on a purchase would key it `undefined` — which React renders
   * without complaint and then reuses across rows.
   */
  id: string;
  kind: LedgerEntryKind;
  title: string;
  summary: string;
  /** `8 Aug 14:09 · gemini max · panel of 5`. */
  meta: string;
  /** `$4.10`, or `+$25.00` for a purchase. Exact — an amount is a fact. */
  amount: string;
  amountStyle: LedgerAmountStyle;
};

export function toRow(entry: LedgerEntry, zone: string): LedgerRowView {
  return {
    id: ledgerEntryId(entry),
    kind: entry.kind,
    title: entry.label.title,
    summary: entry.label.summary,
    meta: ledgerMetaParts(entry, zone).join(META_SEPARATOR),
    amount: formatLedgerAmount(entry),
    amountStyle: ledgerAmountStyle(entry),
  };
}

export type LedgerView = {
  rows: LedgerRowView[];
  /** `August 2026`. */
  periodHeading: string;
  /** `$58.60 across 11 runs` — the whole period, never the page, spend only. */
  periodTotal: string;
  /** `Showing 6 of 11`, or null when the page IS the period. */
  showing: string | null;
  nextCursor: string | null;
  basisNote: string;
  isEmpty: boolean;
};

export function toView(page: LedgerPage): LedgerView {
  const rows = page.entries.map((entry) => toRow(entry, page.zone));
  return {
    rows,
    periodHeading: page.summary.longLabel,
    periodTotal: formatLedgerSummary(page.summary),
    // Only stated when it is actually a subset. "Showing 4 of 4" is noise, and
    // the count comes from the period summary rather than from the page so it
    // agrees with the total beside it.
    showing:
      rows.length < page.summary.runCount
        ? `Showing ${rows.length} of ${page.summary.runCount}`
        : null,
    nextCursor: page.nextCursor,
    basisNote: page.basisNote,
    isEmpty: rows.length === 0 && page.summary.runCount === 0,
  };
}

/**
 * Whether any row would render without words. Used by a test, not by the UI.
 *
 * The acceptance criterion is a claim about every render path, and a claim
 * about every path is only checkable if there is one function that can be
 * asked. This is that function.
 */
export function hasBareRow(view: LedgerView): boolean {
  return view.rows.some((row) => row.title.trim() === '' || row.summary.trim() === '');
}
