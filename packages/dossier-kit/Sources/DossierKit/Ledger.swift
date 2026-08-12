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
    /// A run that produced nothing to summarise: failed, stalled, cancelled, refused.
    public static let noReportSummary = "This run produced no report to summarise."
    /// A deployment with no utility model: generation never ran and was never billed.
    public static let noSummaryModelSummary = "No summary model is configured for this run."
    /// The wire limits, mirroring `MAX_LABEL_TITLE` / `MAX_LABEL_SUMMARY`.
    public static let maxTitle = 300
    public static let maxSummary = 600
}

/// Why no generated pair will ever arrive.
///
/// Three reasons, one provenance. `unavailable` already answers the only
/// machine-facing question a provenance exists to answer — *is this label real,
/// and will it improve?* — identically for all three, so this is deliberately
/// **not** a fourth provenance. It selects the sentence a human reads.
///
/// The sentences are not interchangeable. "The title for this run could not be
/// generated", said about a run cancelled before it wrote anything, implies a
/// report existed and an attempt was made. Both are false, and a small lie by
/// implication is still the guessing this product's whole claim is against.
public enum LabelUnavailableReason: String, Codable, Sendable, CaseIterable {
    /// Generation ran and failed.
    case generationFailed = "generation-failed"
    /// The run produced no report at all — it failed, stalled, or was cancelled.
    case noReport = "no-report"
    /// No utility model is configured, so generation never ran and never billed.
    case noSummaryModel = "no-summary-model"

    /// The sentence this reason puts on the row.
    ///
    /// **Nothing branches on this text.** `provenance` is the discriminant;
    /// matching on prose is how a wording change silently breaks a client.
    public var summary: String {
        switch self {
        case .generationFailed: return RunLabelText.unavailableSummary
        case .noReport: return RunLabelText.noReportSummary
        case .noSummaryModel: return RunLabelText.noSummaryModelSummary
        }
    }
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

    /// Apply a generated pair over an existing label, or fall back honestly.
    ///
    /// **The only way a label becomes `.generated`.** There is deliberately no
    /// constructor that takes a provenance — a fabricated pair wearing the
    /// provenance that means "a model really wrote this" is the one failure
    /// this feature cannot ship.
    ///
    /// Both fields are cut to the wire limits, which is a real defect guard:
    /// the engine's run store permits a 5,000-character summary while the wire
    /// permits 600, so an ordinary generated summary can be nine times what the
    /// schema accepts. Passing it through turns a run that worked into a
    /// rejected commit.
    public static func applyGeneratedPair(
        _ current: RunLabel,
        title: String,
        summary: String
    ) -> RunLabel {
        let cleanTitle = collapseWhitespace(title)
        let cleanSummary = collapseWhitespace(summary)
        if cleanTitle.isEmpty || cleanSummary.isEmpty {
            return resolveSettled(current, reason: .generationFailed)
        }
        return RunLabel(
            title: cutToWireLimit(cleanTitle, to: RunLabelText.maxTitle),
            summary: cutToWireLimit(cleanSummary, to: RunLabelText.maxSummary),
            provenance: .generated
        )
    }

    /// Close out a label whose run settled without a generated pair.
    ///
    /// **`provisional` is a promise.** "Summary pending" tells somebody a real
    /// summary is coming; if generation never lands, an unresolved row keeps
    /// promising for ever — the unlabelled debit this feature exists to abolish,
    /// in a politer hat.
    ///
    /// Only `provisional` resolves. `generated` is never downgraded, and
    /// `unavailable` is terminal — re-resolving would let a later, vaguer reason
    /// overwrite the specific one recorded first. That also makes this
    /// idempotent, which matters because a settle replays from a journal any
    /// number of times.
    ///
    /// Call it **on settle only**: while a run is live, `provisional` is simply
    /// true, and pre-empting it states that generation failed before it was
    /// attempted.
    public static func resolveSettled(
        _ current: RunLabel,
        reason: LabelUnavailableReason
    ) -> RunLabel {
        guard current.provenance == .provisional else { return current }
        // The title survives: it is already the person's own words and already
        // non-blank, and keeping it is what makes the row legible as the same
        // row before and after the swap.
        return RunLabel(title: current.title, summary: reason.summary, provenance: .unavailable)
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

    /// Cut so the result satisfies the **wire** limit, not just the code-point one.
    ///
    /// `cut(_:to:)` above counts unicode scalars, deliberately, so this and its
    /// TypeScript twin agree without a segmentation table. The wire schema's
    /// `.max()` counts UTF-16 units, and the two differ by up to a factor of two
    /// outside the BMP — a title of 300 astral scalars is 601 UTF-16 units and is
    /// refused by the very schema the cut exists to satisfy.
    ///
    /// `fromQuestion` never meets this: its own limit of 96 cannot exceed 300
    /// units however astral the question. That is a margin it happens to have
    /// rather than one it was given, so this does not rely on the same luck — a
    /// generated pair is cut at the wire limit itself, and an emoji-heavy title
    /// is an ordinary thing for a model to write.
    ///
    /// Inside the BMP the two units coincide and this returns `cut` unchanged,
    /// so every case the shared fixture pins is untouched.
    private static func cutToWireLimit(_ text: String, to limit: Int) -> String {
        let cutText = cut(text, to: limit)
        if cutText.utf16.count <= limit { return cutText }

        var kept = String.UnicodeScalarView()
        var units = 0
        for scalar in text.unicodeScalars {
            // `limit - 1` leaves room for the ellipsis that marks the cut.
            let width = UTF16.width(scalar)
            if units + width > limit - 1 { break }
            kept.append(scalar)
            units += width
        }
        return trimTrailingWhitespace(String(kept)) + "…"
    }
}

// MARK: - What a transaction is

/// What the money actually did. Four states, and **no row holds all four** —
/// the two row kinds below take disjoint subsets of them.
public enum LedgerState: String, Codable, Sendable, CaseIterable {
    /// The estimate's high end is reserved and the run is in flight, or a
    /// payment has been started and not yet confirmed. The amount is real: it is
    /// subtracted from the remainder and it refuses other runs.
    case committed
    /// Reconciled to actuals. A free-panel run settles at zero; a confirmed
    /// credit purchase settles at what was paid.
    case settled
    /// The run stopped and the commitment stands. `UsageStore.settle` already
    /// refuses to refund on failure; this records that rather than adding to it.
    /// **Runs only.**
    case cancelled
    /// A credit purchase reversed. **Declared with no producer in DOS-credits:**
    /// credits are not refundable in-product, and fixing the wire shape now
    /// means adding the support action later is not a breaking contract change.
    /// **Purchases only.**
    case refunded
}

/// A run is never `refunded`: a committed estimate is not given back.
public enum LedgerRunState: String, Codable, Sendable, CaseIterable {
    case committed, settled, cancelled
}

/// A purchase is never `cancelled`: money either arrived, or went back.
public enum LedgerPurchaseState: String, Codable, Sendable, CaseIterable {
    case committed, settled, refunded
}

/// The two kinds of row this ledger holds.
public enum LedgerEntryKind: String, Codable, Sendable, CaseIterable {
    case run
    case creditPurchase = "credit-purchase"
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
public struct LedgerRunEntry: Sendable, Equatable {
    public let runId: String
    public let label: RunLabel
    /// The whole run's charge. Always the sum of `charges`.
    public let amountCents: Cents
    public let state: LedgerRunState
    /// When the charge was made, epoch **milliseconds**, matching the wire.
    public let at: Int
    public let engine: LedgerEngine
    public let panel: LedgerPanel?
    public let charges: [LedgerCharge]

    public init(
        runId: String,
        label: RunLabel,
        amountCents: Cents,
        state: LedgerRunState,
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

/// One credit purchase, one row — **in this same ledger, not a second table.**
///
/// What a purchase is not, it cannot claim to be: there is no engine, no panel
/// and no `charges` here, so a purchase cannot pretend to have spent on a
/// provider. `amountCents` stays unsigned; direction lives in the case, and
/// `LedgerRow.amount` writes the leading `+`.
public struct LedgerPurchaseEntry: Sendable, Equatable {
    /// The payment this row records. Idempotency key for the grant.
    public let purchaseId: String
    public let label: RunLabel
    public let amountCents: Cents
    public let state: LedgerPurchaseState
    public let at: Int

    public init(
        purchaseId: String,
        label: RunLabel,
        amountCents: Cents,
        state: LedgerPurchaseState,
        at: Int
    ) {
        self.purchaseId = purchaseId
        self.label = label
        self.amountCents = amountCents
        self.state = state
        self.at = at
    }
}

/// A row is a run's cost or a credit purchase, and the two cannot be confused:
/// every reader must switch before it can reach a field only one of them has.
///
/// The enum owns the `Codable` conformance rather than each case's struct, so
/// the `kind` discriminant is read once, in one place, and a payload can never
/// be decoded into the wrong shape by a synthesised initialiser.
public enum LedgerEntry: Codable, Sendable, Equatable {
    case run(LedgerRunEntry)
    case creditPurchase(LedgerPurchaseEntry)

    /// The row's identity, without the caller knowing which case it holds.
    /// Both clients key a list on this.
    public var id: String {
        switch self {
        case let .run(entry): return entry.runId
        case let .creditPurchase(entry): return entry.purchaseId
        }
    }

    public var kind: LedgerEntryKind {
        switch self {
        case .run: return .run
        case .creditPurchase: return .creditPurchase
        }
    }

    public var label: RunLabel {
        switch self {
        case let .run(entry): return entry.label
        case let .creditPurchase(entry): return entry.label
        }
    }

    public var amountCents: Cents {
        switch self {
        case let .run(entry): return entry.amountCents
        case let .creditPurchase(entry): return entry.amountCents
        }
    }

    public var at: Int {
        switch self {
        case let .run(entry): return entry.at
        case let .creditPurchase(entry): return entry.at
        }
    }

    private enum CodingKeys: String, CodingKey {
        case kind, runId, purchaseId, label, amountCents, state, at, engine, panel, charges
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(LedgerEntryKind.self, forKey: .kind) {
        case .run:
            self = .run(
                LedgerRunEntry(
                    runId: try container.decode(String.self, forKey: .runId),
                    label: try container.decode(RunLabel.self, forKey: .label),
                    amountCents: try container.decode(Cents.self, forKey: .amountCents),
                    state: try container.decode(LedgerRunState.self, forKey: .state),
                    at: try container.decode(Int.self, forKey: .at),
                    engine: try container.decode(LedgerEngine.self, forKey: .engine),
                    panel: try container.decodeIfPresent(LedgerPanel.self, forKey: .panel),
                    charges: try container.decode([LedgerCharge].self, forKey: .charges)
                )
            )
        case .creditPurchase:
            self = .creditPurchase(
                LedgerPurchaseEntry(
                    purchaseId: try container.decode(String.self, forKey: .purchaseId),
                    label: try container.decode(RunLabel.self, forKey: .label),
                    amountCents: try container.decode(Cents.self, forKey: .amountCents),
                    state: try container.decode(LedgerPurchaseState.self, forKey: .state),
                    at: try container.decode(Int.self, forKey: .at)
                )
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(kind, forKey: .kind)
        switch self {
        case let .run(entry):
            try container.encode(entry.runId, forKey: .runId)
            try container.encode(entry.label, forKey: .label)
            try container.encode(entry.amountCents, forKey: .amountCents)
            try container.encode(entry.state, forKey: .state)
            try container.encode(entry.at, forKey: .at)
            try container.encode(entry.engine, forKey: .engine)
            try container.encodeIfPresent(entry.panel, forKey: .panel)
            try container.encode(entry.charges, forKey: .charges)
        case let .creditPurchase(entry):
            try container.encode(entry.purchaseId, forKey: .purchaseId)
            try container.encode(entry.label, forKey: .label)
            try container.encode(entry.amountCents, forKey: .amountCents)
            try container.encode(entry.state, forKey: .state)
            try container.encode(entry.at, forKey: .at)
        }
    }
}

public enum LedgerPurchaseText {
    public static let title = "Credit top-up"
    /// What a purchase row writes where a run writes its engine.
    public static let meta = "credit top-up"

    /// The words a purchase row carries. Total, and with no model call, so
    /// DOS-ledger's rule that a charge cannot be unlabelled holds for the new
    /// case without a new mechanism.
    public static func label(_ amountCents: Cents) -> RunLabel {
        RunLabel(
            title: title,
            summary: "\(Money.format(amountCents, .exact)) added — credits pay for a run when no key of yours covers it.",
            provenance: .generated
        )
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

        switch entry {
        case let .run(run):
            if run.state == .cancelled { return [stamp, LedgerRunState.cancelled.rawValue] }
            var parts = [stamp, run.engine.label]
            if let panel = run.panel { parts.append(panel.label) }
            if run.state == .committed { parts.append(LedgerRunState.committed.rawValue) }
            return parts

        case let .creditPurchase(purchase):
            // The same grammar, with `credit top-up` where the engine goes, so
            // the two kinds read as one list rather than as two formats sharing
            // a column. `settled` adds nothing: a confirmed purchase is the
            // resting state and the amount already says what happened.
            var parts = [stamp, LedgerPurchaseText.meta]
            if purchase.state == .committed { parts.append(LedgerPurchaseState.committed.rawValue) }
            if purchase.state == .refunded { parts.append(LedgerPurchaseState.refunded.rawValue) }
            return parts
        }
    }

    public static func metaLine(_ entry: LedgerEntry, zone: String) -> String {
        metaParts(entry, zone: zone).joined(separator: Ledger.metaSeparator)
    }

    /// How the amount is painted. There is no `strikethrough` and no `error`
    /// case: a cancelled run's money was really spent, so striking it through
    /// would be a lie about the balance. The only distinction the mock draws is
    /// that a zero is faint — present, countable, and visibly not a charge.
    ///
    /// A purchase is therefore never faint: the wire refuses a zero one.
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
    /// The leading `+` on a purchase is the only marker of direction in the
    /// list, and it is enough: the row's own words already say what it is.
    public static func amount(_ entry: LedgerEntry) -> String {
        let money = Money.format(entry.amountCents, .exact)
        switch entry {
        case .run: return money
        case .creditPurchase: return "+\(money)"
        }
    }
}

// MARK: - The period summary

/// The period's totals. **Spend only — credit purchases are not in it.**
///
/// The mock's period bar reads `$58.60 across 11 runs`, and its own words are a
/// *run* count. Folding a top-up into that figure would make it mean neither
/// spend nor turnover, on the one screen where a person is reconciling money.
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
