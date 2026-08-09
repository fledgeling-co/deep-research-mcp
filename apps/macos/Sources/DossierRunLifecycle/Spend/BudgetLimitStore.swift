import Foundation
import AppCore
import DossierKit

/// A `setBudget` payload, validated.
///
/// The bounds are `packages/contract`'s `setBudgetRequestSchema`, restated rather
/// than re-decided — `BudgetContractParityTests` pins every constant here to the
/// TypeScript literal, the same discipline `BudgetGuard` is already held to. A
/// Mac that accepted a ceiling the server would reject is a Mac whose budget
/// stops meaning the same thing the moment anything syncs.
///
/// ## A refusal is a value here too
///
/// `parse` returns a `Result`, and a bad payload produces a sentence a person can
/// read rather than a silently dropped intent. That matters more than it looks:
/// before this feature `setBudget` was consumed and discarded, so pressing the
/// button did nothing and said nothing — which is the failure mode this whole
/// item exists to end.
public struct BudgetLimitRequest: Equatable, Sendable {
    public let provider: ProviderId
    /// Zero means **clear the ceiling**, which is not the same as a ceiling of
    /// zero. `BudgetPosition.resolve` treats an absent limit as an absent budget
    /// and a zero one would refuse every run on that key.
    public let limitCents: Cents
    public let warnThreshold: Double
    public let period: BudgetPeriod

    public init(provider: ProviderId, limitCents: Cents, warnThreshold: Double, period: BudgetPeriod) {
        self.provider = provider
        self.limitCents = limitCents
        self.warnThreshold = warnThreshold
        self.period = period
    }

    /// `MAX_LIMIT_CENTS` — $1,000,000.
    public static let maximumLimitCents: Cents = 100_000_000
    /// `MIN_WARN_THRESHOLD`.
    public static let minimumWarnThreshold = 0.5
    /// `DEFAULT_WARN_THRESHOLD`, and the value the mock's card states.
    public static let defaultWarnThreshold = BudgetPosition.defaultWarnThreshold
    /// `SELECTABLE_BUDGET_PERIODS` — the set a **write** may name, which is not
    /// the set the wire can carry. `BudgetPeriod` keeps all three so a shipped
    /// client can decode a period it cannot yet choose.
    public static let selectablePeriods: [BudgetPeriod] = [.calendarMonth]

    public enum Refusal: Error, Equatable, Sendable {
        case unknownProvider(String)
        case limitNotANumber(String)
        case limitOutOfRange(Cents)
        case thresholdOutOfRange(Double)
        case periodNotSelectable(String)

        /// A sentence, and one that says what happened to the ceiling that was
        /// already there. "Nothing was changed" is the part a person most needs
        /// and least assumes.
        public var message: String {
            switch self {
            case let .unknownProvider(raw):
                return "`\(raw)` names no provider this Mac holds a budget for. "
                    + "Nothing was changed."
            case let .limitNotANumber(raw):
                return "`\(raw)` is not a whole number of cents, so no ceiling was set. "
                    + "Nothing was changed."
            case .limitOutOfRange:
                return "A budget is capped at \(Money.format(maximumLimitCents)). "
                    + "Nothing was changed and the old ceiling still applies."
            case .thresholdOutOfRange:
                return "A warning threshold sits between "
                    + "\(Int(minimumWarnThreshold * 100))% and 100%. Nothing was changed."
            case let .periodNotSelectable(raw):
                return "`\(raw)` is not a period a budget can be written against. "
                    + "Nothing was changed."
            }
        }
    }

    public static func parse(_ payload: [String: String]) -> Result<BudgetLimitRequest, Refusal> {
        let rawProvider = payload[IntentPayload.provider] ?? ""
        guard let provider = ProviderId(rawValue: rawProvider) else {
            return .failure(.unknownProvider(rawProvider))
        }

        // Absent is refused rather than defaulted. A `setBudget` with no ceiling
        // is not a request to clear one — an explicit `0` is — and guessing which
        // of the two somebody meant is guessing about money.
        let rawLimit = payload[IntentPayload.limitCents] ?? ""
        guard let limit = Cents(rawLimit), limit >= 0 else {
            return .failure(.limitNotANumber(rawLimit))
        }
        guard limit <= maximumLimitCents else {
            return .failure(.limitOutOfRange(limit))
        }

        // Absent takes the contract's own default. A present-but-unreadable value
        // does not: a typo must not quietly move where the warning fires.
        let threshold: Double
        if let rawThreshold = payload[IntentPayload.warnThreshold] {
            guard let parsed = Double(rawThreshold) else {
                return .failure(.thresholdOutOfRange(0))
            }
            threshold = parsed
        } else {
            threshold = defaultWarnThreshold
        }
        guard threshold >= minimumWarnThreshold, threshold < 1 else {
            return .failure(.thresholdOutOfRange(threshold))
        }

        let rawPeriod = payload[IntentPayload.period] ?? BudgetPeriod.calendarMonth.rawValue
        guard let period = BudgetPeriod(rawValue: rawPeriod),
              selectablePeriods.contains(period) else {
            return .failure(.periodNotSelectable(rawPeriod))
        }

        return .success(BudgetLimitRequest(
            provider: provider, limitCents: limit, warnThreshold: threshold, period: period
        ))
    }

    /// The ceiling this request asks for, or nil when it asks for none.
    public var limit: BudgetLimit? {
        guard limitCents > 0 else { return nil }
        return BudgetLimit(provider: provider, limitCents: limitCents, warnThreshold: warnThreshold)
    }
}

/// Where this Mac's ceilings live.
///
/// The gap this closes is exact: `RunHost.budgetLimits` defaulted to `{ [] }` and
/// **nothing in the product ever supplied one**, so the refuse-before-spend path
/// that `DOS-spend-commit` built could not be reached outside its own suite. This
/// is the producer.
///
/// It is deliberately small. It holds ceilings and nothing else — no spend, no
/// period arithmetic, no verdict. `SpendLedger` derives what has been spent from
/// the journals and `BudgetGuard` decides; a store that also remembered spend
/// would be a second opinion about money, which is the thing every type on this
/// path is written to make impossible.
public final class BudgetLimitStore: @unchecked Sendable {
    private let file: URL
    private let lock = NSLock()

    public init(paths: ShellPaths = .default()) {
        self.file = paths.budgetsFile
    }

    /// One stored ceiling. A record rather than reusing `BudgetLimit` directly:
    /// the period is written even though only one is selectable, because a file
    /// that recorded no period would have to be reinterpreted when a second one
    /// arrives.
    struct Row: Codable, Equatable {
        var provider: String
        var limitCents: Int
        var warnThreshold: Double
        var period: String
    }

    struct Document: Codable, Equatable {
        static let currentVersion = 1
        var version: Int = Document.currentVersion
        var rows: [Row] = []

        /// Field by field, for the reason `StatusSnapshot` is: a file written
        /// before a field existed must degrade to a missing value rather than to
        /// a thrown decode that loses every ceiling on the machine.
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            version = try c.decodeIfPresent(Int.self, forKey: .version) ?? Document.currentVersion
            rows = try c.decodeIfPresent([Row].self, forKey: .rows) ?? []
        }

        init(version: Int = Document.currentVersion, rows: [Row] = []) {
            self.version = version
            self.rows = rows
        }
    }

    /// What the host refuses against. An unreadable or absent file is **no
    /// ceilings**, which is the state the product was already in — a store that
    /// threw here would stop every run on a Mac whose disk hiccupped.
    public func limits() -> [BudgetLimit] {
        lock.withLock { read().rows }
            .compactMap { row in
                guard let provider = ProviderId(rawValue: row.provider), row.limitCents > 0 else {
                    return nil
                }
                return BudgetLimit(
                    provider: provider,
                    limitCents: row.limitCents,
                    warnThreshold: row.warnThreshold
                )
            }
    }

    /// The threshold and period a person chose, for the editor to open on.
    public func stored(for provider: ProviderId) -> BudgetLimitRequest? {
        guard let row = lock.withLock({ read().rows }).first(where: { $0.provider == provider.rawValue }),
              let period = BudgetPeriod(rawValue: row.period) else { return nil }
        return BudgetLimitRequest(
            provider: provider,
            limitCents: row.limitCents,
            warnThreshold: row.warnThreshold,
            period: period
        )
    }

    public enum WriteError: Error, Equatable {
        case couldNotWrite(String)
    }

    /// Applies one request. A zero ceiling **removes** the row rather than
    /// storing a zero, so "no budget" has exactly one representation on disk and
    /// `limits()` cannot produce a ceiling nothing meant.
    public func apply(_ request: BudgetLimitRequest) throws {
        try lock.withLock {
            var document = read()
            document.rows.removeAll { $0.provider == request.provider.rawValue }
            if request.limitCents > 0 {
                document.rows.append(Row(
                    provider: request.provider.rawValue,
                    limitCents: request.limitCents,
                    warnThreshold: request.warnThreshold,
                    period: request.period.rawValue
                ))
            }
            document.rows.sort { $0.provider < $1.provider }
            try write(document)
        }
    }

    // MARK: - Disk

    private func read() -> Document {
        guard let data = try? Data(contentsOf: file),
              let document = try? JSONDecoder().decode(Document.self, from: data) else {
            return Document()
        }
        return document
    }

    private func write(_ document: Document) throws {
        do {
            try FileManager.default.createDirectory(
                at: file.deletingLastPathComponent(), withIntermediateDirectories: true
            )
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .prettyPrinted]
            var stamped = document
            stamped.version = Document.currentVersion
            // Atomic: a sibling temp file and a rename, so a host reading on its
            // next tick sees the old ceilings or the new ones and never half a
            // file. The status file is written the same way for the same reason.
            try encoder.encode(stamped).write(to: file, options: .atomic)
        } catch {
            throw WriteError.couldNotWrite(error.localizedDescription)
        }
    }
}
