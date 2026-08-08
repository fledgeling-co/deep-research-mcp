import Foundation

/// The ledger — the Swift half of `packages/contract/src/ledger.ts` and
/// `label.ts`.
///
/// Every transaction row carries the run's AI-generated title and one-line
/// summary (APPS-00 § The ledger is legible). The consequence, and the reason
/// this file exists at all rather than the clients formatting rows themselves:
/// the Mac, the phone and the web must render one account's ledger identically,
/// and "identically" is a claim only a shared fixture table can hold up.
///
/// Pinned to the TypeScript side by
/// `packages/contract/src/ledger.fixtures.json`. Drift on either side fails the
/// other side's suite — the mechanism that caught a real 86-vs-87 percentage
/// divergence in `DOS-keys-budgets`.

// MARK: - The basis, stated once

public enum Ledger {
    /// What these numbers ARE, on every surface that shows a total.
    ///
    /// The ledger does not reconcile against a provider console and says so: a
    /// commitment charges the estimate band's HIGH end and settles to actuals
    /// only when a run reports them, so an unsettled run reads higher here than
    /// at the provider. One constant rather than three sentences, so a user who
    /// checks two clients does not read two claims.
    public static let basisNote =
        "Dossier's own committed and settled figures. Your provider's console is the billing record and may differ."

    /// The mono meta line's separator.
    public static let metaSeparator = " · "
}

// MARK: - The label

/// Where a row's words came from. Three cases and deliberately no fourth.
public enum LabelProvenance: String, Codable, Sendable, CaseIterable {
    /// The model produced both. The normal end state.
    case generated
    /// The charge committed before generation returned. Expected, and expected
    /// to be replaced.
    case provisional
    /// Generation ran and failed. **Terminal, and stated on the row.** A failed
    /// title that silently shows the user's own question back, dressed as a
    /// title, is the opaque debit this feature exists to abolish.
    case unavailable
}

public struct RunLabel: Codable, Sendable, Equatable {
    public let title: String
    public let summary: String
    public let provenance: LabelProvenance

    public init(title: String, summary: String, provenance: LabelProvenance) {
        self.title = title
        self.summary = summary
        self.provenance = provenance
    }

    /// Whether this label could legally have been written by the contract.
    ///
    /// The wire schema refuses a blank title or summary; a value decoded from
    /// JSON here has not been through that schema, so the check is available
    /// rather than assumed.
    public var isWellFormed: Bool {
        !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

public enum RunLabelText {
    public static let provisionalSummary = "Summary pending — this run's label is provisional."
    public static let unavailableSummary = "The title for this run could not be generated."
    public static let untitledRun = "Untitled run"
    /// The semantic cap on a derived title, not the visual one.
    public static let derivedTitleLimit = 96
}

public enum RunLabelFactory {
    /// A question in, a valid label out. **Total** — there is no input for which
    /// this yields a blank title, which is what lets the label be required.
    ///
    /// `provenance` may only be `.provisional` or `.unavailable`: a label
    /// derived from the question is by definition not one a model generated,
    /// and letting a caller claim otherwise would put a fabricated title on a
    /// row that reads as authoritative.
    public static func fromQuestion(
        _ question: String,
        provenance: LabelProvenance = .provisional
    ) -> RunLabel {
        let summary = provenance == .unavailable
            ? RunLabelText.unavailableSummary
            : RunLabelText.provisionalSummary
        let effective: LabelProvenance = provenance == .generated ? .provisional : provenance

        let collapsed = collapseWhitespace(question)
        if collapsed.isEmpty {
            return RunLabel(title: RunLabelText.untitledRun, summary: summary, provenance: effective)
        }

        let firstSentence = Self.firstSentence(of: collapsed)
        let title = cut(firstSentence.trimmingCharacters(in: .whitespaces), to: RunLabelText.derivedTitleLimit)
        return RunLabel(
            title: title.isEmpty ? RunLabelText.untitledRun : title,
            summary: summary,
            provenance: effective
        )
    }

    /// Apply a generated label over an existing one, never the reverse.
    ///
    /// Generation finishes after the charge, so these arrive out of order under
    /// any retry; putting the placeholder back on a row that already reads
    /// properly is the regression this prevents.
    public static func upgrade(_ current: RunLabel, with incoming: RunLabel) -> RunLabel {
        if current.provenance == .generated && incoming.provenance != .generated { return current }
        return incoming
    }

    private static func collapseWhitespace(_ text: String) -> String {
        text.split(whereSeparator: { $0.isWhitespace })
            .joined(separator: " ")
            .trimmingCharacters(in: .whitespaces)
    }

    /// The first sentence of a research question is nearly always its subject.
    ///
    /// The 12-scalar floor exists for abbreviations: "e.g. what does managed
    /// Postgres cost" has a full stop at offset 1, and cutting there yields a
    /// title of "e" — the blank-ish title this whole file exists to prevent.
    private static func firstSentence(of text: String) -> String {
        let scalars = Array(text.unicodeScalars)
        for (index, scalar) in scalars.enumerated() where scalar == "." || scalar == "?" || scalar == "!" {
            if index < 12 { break }
            return String(String.UnicodeScalarView(scalars[0..<index]))
        }
        return text
    }

    /// Cut at CODE POINTS, not UTF-16 units and not grapheme clusters.
    ///
    /// This has a TypeScript twin and the three candidate units disagree.
    /// `String.utf16` differs from JavaScript's `Array.from` for anything
    /// outside the BMP; grapheme clusters would put a Unicode version into the
    /// wire contract. `unicodeScalars` is what both languages produce
    /// identically with no library, so it is the unit the fixture can pin.
    private static func cut(_ text: String, to limit: Int) -> String {
        let scalars = Array(text.unicodeScalars)
        if scalars.count <= limit { return text }

        let hard = String(String.UnicodeScalarView(scalars[0..<limit]))
        let body: String
        if let lastSpace = hard.lastIndex(of: " "),
           hard.unicodeScalars.distance(from: hard.unicodeScalars.startIndex, to: lastSpace.samePosition(in: hard.unicodeScalars) ?? hard.unicodeScalars.startIndex) >= limit / 2 {
            body = String(hard[hard.startIndex..<lastSpace])
        } else {
            // A question whose first word is longer than the limit would cut to
            // nothing at a word boundary, reintroducing the blank title.
            body = hard
        }
        return trimTrailingWhitespace(body) + "…"
    }

    private static func trimTrailingWhitespace(_ text: String) -> String {
        var out = text
        while let last = out.last, last.isWhitespace { out.removeLast() }
        return out
    }
}

// MARK: - What a transaction is

/// Three states, matching what the money actually does.
public enum LedgerState: String, Codable, Sendable, CaseIterable {
    /// The estimate's high end is reserved and the run is in flight. The amount
    /// is real: it is subtracted from the remainder and it refuses other runs.
    case committed
    /// Reconciled to actuals. A free-panel run settles at zero.
    case settled
    /// The run stopped and the commitment stands. `UsageStore.settle` already
    /// refuses to refund on failure; this records that rather than adding to it.
    case cancelled
}

public enum RunTier: String, Codable, Sendable { case fast, max }

public enum LedgerEngine: Codable, Sendable, Equatable {
    case provider(id: String, tier: RunTier)
    /// A panel of signed-in CLIs spends no API credit. It is still a run.
    case freePanel

    private enum CodingKeys: String, CodingKey { case kind, provider, tier }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(String.self, forKey: .kind) {
        case "provider":
            self = .provider(
                id: try container.decode(String.self, forKey: .provider),
                tier: try container.decode(RunTier.self, forKey: .tier)
            )
        case "free-panel":
            self = .freePanel
        case let other:
            throw DecodingError.dataCorruptedError(
                forKey: .kind, in: container, debugDescription: "unknown engine kind \(other)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .provider(id, tier):
            try container.encode("provider", forKey: .kind)
            try container.encode(id, forKey: .provider)
            try container.encode(tier, forKey: .tier)
        case .freePanel:
            try container.encode("free-panel", forKey: .kind)
        }
    }

    var label: String {
        switch self {
        case let .provider(id, tier): return "\(id) \(tier.rawValue)"
        case .freePanel: return "free panel"
        }
    }
}

public enum LedgerPanel: Codable, Sendable, Equatable {
    case providers(count: Int)
    case clis(count: Int)

    private enum CodingKeys: String, CodingKey { case kind, count }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let count = try container.decode(Int.self, forKey: .count)
        switch try container.decode(String.self, forKey: .kind) {
        case "providers": self = .providers(count: count)
        case "clis": self = .clis(count: count)
        case let other:
            throw DecodingError.dataCorruptedError(
                forKey: .kind, in: container, debugDescription: "unknown panel kind \(other)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .providers(count):
            try container.encode("providers", forKey: .kind)
            try container.encode(count, forKey: .count)
        case let .clis(count):
            try container.encode("clis", forKey: .kind)
            try container.encode(count, forKey: .count)
        }
    }

    var label: String {
        switch self {
        case let .providers(count): return "panel of \(count)"
        case let .clis(count): return "\(count) CLIs"
        }
    }
}

public struct LedgerCharge: Codable, Sendable, Equatable {
    public let provider: String
    public let cents: Cents

    public init(provider: String, cents: Cents) {
        self.provider = provider
        self.cents = cents
    }
}

/// One run, one row — the unit a person recognises.
public struct LedgerEntry: Codable, Sendable, Equatable {
    public let runId: String
    public let label: RunLabel
    /// The whole run's charge. Always the sum of `charges`.
    public let amountCents: Cents
    public let state: LedgerState
    /// When the charge was made, epoch **milliseconds**, matching the wire.
    public let at: Int
    public let engine: LedgerEngine
    public let panel: LedgerPanel?
    public let charges: [LedgerCharge]

    public init(
        runId: String,
        label: RunLabel,
        amountCents: Cents,
        state: LedgerState,
        at: Int,
        engine: LedgerEngine,
        panel: LedgerPanel?,
        charges: [LedgerCharge]
    ) {
        self.runId = runId
        self.label = label
        self.amountCents = amountCents
        self.state = state
        self.at = at
        self.engine = engine
        self.panel = panel
        self.charges = charges
    }

    /// A total that does not match its parts is the oldest ledger bug there is.
    /// The wire schema refuses one; this is the same check on a decoded value.
    public var totalsAgree: Bool {
        charges.reduce(0) { $0 + $1.cents } == amountCents
    }
}

// MARK: - How a row reads

public enum LedgerRow {
    private static let shortMonths = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]

    /// `8 Aug 14:09`, in the account's zone.
    ///
    /// Assembled from calendar components and a local month table rather than
    /// from a `DateFormatter` pattern. `DateFormatter`'s `MMM` and JavaScript's
    /// `Intl` agree today and are free to disagree at any ICU or OS revision,
    /// and this string is pinned across the two languages by fixture. Numeric
    /// components are the stable thing both can produce.
    public static func when(at: Int, zone: String) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: zone) ?? TimeZone(secondsFromGMT: 0)!
        let date = Date(timeIntervalSince1970: Double(at) / 1000)
        let parts = calendar.dateComponents([.day, .month, .hour, .minute], from: date)
        let day = parts.day ?? 0
        let month = shortMonths[max(0, min(11, (parts.month ?? 1) - 1))]
        return String(format: "%d %@ %02d:%02d", day, month, parts.hour ?? 0, parts.minute ?? 0)
    }

    /// The mono meta line, as parts: `["8 Aug 14:09", "gemini max", "panel of 5"]`.
    ///
    /// Parts rather than a joined string because iOS drops the line entirely for
    /// width and iPadOS may show a subset; a client that needs fewer takes
    /// fewer, and none of them gets to invent one.
    ///
    /// Two state rules, both taken from the mocks rather than reasoned into
    /// existence. `cancelled` REPLACES the engine parts with the word, because
    /// the summary is already explaining the cancellation and which engine it
    /// was about to use is no longer the salient fact. `committed` APPENDS the
    /// word and keeps the engine, because a run spending right now is precisely
    /// when the engine matters.
    public static func metaParts(_ entry: LedgerEntry, zone: String) -> [String] {
        let stamp = when(at: entry.at, zone: zone)
        if entry.state == .cancelled { return [stamp, LedgerState.cancelled.rawValue] }

        var parts = [stamp, entry.engine.label]
        if let panel = entry.panel { parts.append(panel.label) }
        if entry.state == .committed { parts.append(LedgerState.committed.rawValue) }
        return parts
    }

    public static func metaLine(_ entry: LedgerEntry, zone: String) -> String {
        metaParts(entry, zone: zone).joined(separator: Ledger.metaSeparator)
    }

    /// How the amount is painted. There is no `strikethrough` and no `error`
    /// case: a cancelled run's money was really spent, so striking it through
    /// would be a lie about the balance. The only distinction the mock draws is
    /// that a zero is faint — present, countable, and visibly not a charge.
    public enum AmountStyle: String, Sendable { case normal, faint }

    public static func amountStyle(_ entry: LedgerEntry) -> AmountStyle {
        entry.amountCents == 0 ? .faint : .normal
    }

    /// `$4.10`, `$0.00`. Exact, always — a ledger amount is a fact, not a band.
    ///
    /// DESIGN.md's "costs are estimate bands, never quotes" governs the moment
    /// BEFORE spend. Once committed, a specific number of cents has been
    /// reserved against a specific budget, and rendering that as `~$3–7` would
    /// be the opposite failure: vagueness about money already taken.
    public static func amount(_ entry: LedgerEntry) -> String {
        Money.format(entry.amountCents, .exact)
    }
}

// MARK: - The period summary

public struct LedgerSummary: Codable, Sendable, Equatable {
    public let periodLabel: String
    public let longLabel: String
    public let totalCents: Cents
    public let runCount: Int

    public init(periodLabel: String, longLabel: String, totalCents: Cents, runCount: Int) {
        self.periodLabel = periodLabel
        self.longLabel = longLabel
        self.totalCents = totalCents
        self.runCount = runCount
    }

    /// `$58.60 across 11 runs`, exactly as the mock's period bar writes it.
    ///
    /// Counted over the whole PERIOD, never over the page. The mock shows that
    /// total above four rows out of eleven, and a summary computed from the page
    /// would quietly turn that into a bug nobody sees until they scroll.
    public var text: String {
        let runs = runCount == 1 ? "1 run" : "\(runCount) runs"
        return "\(Money.format(totalCents, .exact)) across \(runs)"
    }
}

/// A page of the ledger, as the wire delivers it.
public struct LedgerPage: Codable, Sendable {
    public let entries: [LedgerEntry]
    public let summary: LedgerSummary
    /// Opaque. The native clients hand it back untouched; its encoding is
    /// between `apps/api` and itself, which is why there is no cursor type here.
    public let nextCursor: String?
    public let basisNote: String
    /// The account's zone, so every client formats one instant identically.
    public let zone: String
    public let now: Int

    /// Public because the synthesised memberwise initialiser is internal, and
    /// the Mac's presentation tests build pages directly rather than round-
    /// tripping every fixture through JSON.
    public init(
        entries: [LedgerEntry],
        summary: LedgerSummary,
        nextCursor: String?,
        basisNote: String,
        zone: String,
        now: Int
    ) {
        self.entries = entries
        self.summary = summary
        self.nextCursor = nextCursor
        self.basisNote = basisNote
        self.zone = zone
        self.now = now
    }
}
