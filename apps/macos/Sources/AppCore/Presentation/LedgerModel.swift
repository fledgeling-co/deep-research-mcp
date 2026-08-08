import Foundation
import DossierKit

/// The Ledger section, decided.
///
/// Every choice the view makes is taken here so `swift test` can assert it
/// directly — the same split `KeysBudgetsModel` and `PopoverModel` use.
///
/// **Nothing in this file formats anything.** Every string comes from
/// `DossierKit`, which is pinned to `packages/contract` by a shared fixture
/// table, because the brief's fourth acceptance criterion is that one account's
/// ledger reads the same on the Mac, the phone and the web. A model that
/// assembled its own meta line would satisfy that only until someone edited
/// one of the three.
///
/// **What this type deliberately does NOT have** is as load-bearing as what it
/// does. There is no terminal-block flag, no meter, and no progress figure —
/// not as a `false`, not as a `nil`, but absent. DESIGN.md's dark block and
/// pulsing dot depict a run *executing*, and its own self-critique names that
/// block as the thing most likely to metastasise; a `committed` ledger row is
/// exactly where the temptation lands. A row here is words, a mono meta line
/// and an amount. The view cannot render a bar because the model cannot
/// describe one.
public struct LedgerModel: Equatable, Sendable {
    /// `August 2026` — the period bar's heading.
    public let periodHeading: String
    /// `$58.60 across 11 runs`, over the whole period rather than this page.
    public let periodTotal: String
    public let rows: [Row]
    /// Where these numbers came from. Stated on every surface showing a total.
    public let basisNote: String
    /// True only when the period really holds nothing, never merely when this
    /// page does — otherwise paging to the end would claim an empty month.
    public let isEmpty: Bool
    /// Non-nil when older transactions exist. Opaque; handed straight back.
    public let nextCursor: String?
    /// `Showing 6 of 11`, or nil when the page IS the period.
    public let showing: String?

    public struct Row: Equatable, Sendable, Identifiable {
        /// The run id, or the purchase id. Taken from `LedgerEntry.id` rather
        /// than read off the entry: the list now holds two kinds of row, and a
        /// row keyed on a field only one of them has is a row `ForEach` will
        /// reuse.
        public let entryId: String
        public let kind: LedgerEntryKind
        /// The run's AI-generated title, or a stated fallback. Never blank.
        public let title: String
        /// The one-line summary. Never blank, and never dropped for width —
        /// a row without it is the bare debit this section exists to abolish.
        public let summary: String
        /// `8 Aug 14:09 · gemini max · panel of 5`.
        public let meta: String
        /// `$4.10`. Exact, always: a ledger amount is a fact, not a band.
        public let amount: String
        /// `.faint` for a zero, `.normal` otherwise. There is no strikethrough
        /// case, because a cancelled run's money really was spent.
        public let amountStyle: LedgerRow.AmountStyle

        public var id: String { entryId }
    }

    public init(page: LedgerPage) {
        self.periodHeading = page.summary.longLabel
        self.periodTotal = page.summary.text
        self.basisNote = page.basisNote
        self.nextCursor = page.nextCursor
        self.rows = page.entries.map { entry in
            Row(
                entryId: entry.id,
                kind: entry.kind,
                title: entry.label.title,
                summary: entry.label.summary,
                meta: LedgerRow.metaLine(entry, zone: page.zone),
                amount: LedgerRow.amount(entry),
                amountStyle: LedgerRow.amountStyle(entry)
            )
        }
        self.isEmpty = page.entries.isEmpty && page.summary.runCount == 0
        // Only when it is genuinely a subset. "Showing 4 of 4" is noise, and the
        // count comes from the period summary so it agrees with the total above.
        self.showing = page.entries.count < page.summary.runCount
            ? "Showing \(page.entries.count) of \(page.summary.runCount)"
            : nil
    }

    /// The section before anything has been fetched, or while offline.
    ///
    /// Distinct from an empty period: "no transactions yet" is a fact about the
    /// account, and rendering it when the truth is "we have not asked yet" tells
    /// a user their history is gone.
    public static let unloaded = LedgerModel(
        periodHeading: "",
        periodTotal: "",
        rows: [],
        basisNote: Ledger.basisNote,
        isEmpty: false,
        nextCursor: nil,
        showing: nil
    )

    public init(
        periodHeading: String,
        periodTotal: String,
        rows: [Row],
        basisNote: String,
        isEmpty: Bool,
        nextCursor: String?,
        showing: String?
    ) {
        self.periodHeading = periodHeading
        self.periodTotal = periodTotal
        self.rows = rows
        self.basisNote = basisNote
        self.isEmpty = isEmpty
        self.nextCursor = nextCursor
        self.showing = showing
    }

    /// Whether the ledger has been read at all.
    ///
    /// Distinct from `isEmpty` and the distinction is the point: "no
    /// transactions yet" is a claim about the account, and showing it before
    /// anything has been fetched tells a person their spending history is gone.
    public var hasLoaded: Bool { !periodHeading.isEmpty }

    /// Whether any row would render without words.
    ///
    /// The acceptance criterion is a claim about every row on every render path,
    /// and a claim about every path is only checkable if there is one function
    /// that can be asked. This is that function; a test drives it.
    public var hasBareRow: Bool {
        rows.contains { row in
            row.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || row.summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }
}
