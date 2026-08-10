import Foundation
import DossierKit

/// The budget sheet, decided.
///
/// The mock's Keys & budgets screen has carried `Set a budget`, `Edit budget` and
/// `Raise limit` since it was drawn, and none of them opened anything: the control
/// recorded a `setBudget` intent **with an empty payload** into a router that
/// discarded it. This is the surface those three buttons open, and the payload is
/// composed here rather than in a `body` so `swift test` asserts what an intent
/// file will contain.
///
/// ## It parses money in `Decimal`, and refuses rather than guessing
///
/// `$17.40` has no binary representation, so `Double("17.40")! * 100` is
/// `1739.999…`. Truncated that is a ceiling one cent below the one a person typed
/// — against which a run costing exactly the limit is refused, for a reason
/// nothing on screen could explain. The whole product holds money in integer cents
/// for this reason and the one place a human types a decimal is the one place it
/// has to be got right.
///
/// A field that cannot be read is **refused with a sentence**, never rounded to
/// the nearest thing it might have meant.
public struct BudgetEditorModel: Equatable, Sendable {
    public let descriptor: ProviderDescriptorLite
    /// The ceiling in force, from the published status file. Zero means none.
    public let limitCents: Int
    public let warnThreshold: Double
    /// `1 Sep`, or empty when no budget is set and there is nothing to reset.
    public let periodResetLabel: String

    public init(
        descriptor: ProviderDescriptorLite,
        limitCents: Int,
        warnThreshold: Double = BudgetPosition.defaultWarnThreshold,
        periodResetLabel: String = ""
    ) {
        self.descriptor = descriptor
        self.limitCents = limitCents
        self.warnThreshold = warnThreshold
        self.periodResetLabel = periodResetLabel
    }

    public var hasBudget: Bool { limitCents > 0 }

    public var title: String { "Monthly budget — \(descriptor.label)" }

    /// What the amount field opens with. Empty when there is no ceiling, because
    /// `$0.00` in the box reads as a ceiling of zero — which would refuse every
    /// run on that key rather than none.
    public var amountFieldValue: String {
        hasBudget ? Self.amountText(limitCents) : ""
    }

    public static let amountFieldPrompt = "$0.00 — no ceiling"

    /// The sentence under the field. It states the one thing a person does not
    /// assume: a reservation counts when it is taken, not when the run lands.
    public static let ceilingNote =
        "Runs drawing on this key are refused once the month's committed spend would pass this. "
            + "A reservation counts the moment it is taken, not when the run lands."

    /// The period, stated rather than offered. `packages/contract`'s selectable
    /// set holds one value and its own comment records that widening the accepted
    /// set before a picker existed was a reachable 500.
    public var periodLine: String {
        periodResetLabel.isEmpty
            ? "the only period a budget can be written against"
            : "resets \(periodResetLabel) · the only period a budget can be written against"
    }

    public static let periodTitle = "Calendar month"

    /// The thresholds the sheet offers, the contract's default first.
    public static let offeredThresholds: [Double] = [0.8, 0.5, 0.6, 0.7, 0.9]

    public static func thresholdTitle(_ value: Double) -> String {
        "\(Int((value * 100).rounded()))% of the ceiling"
    }

    public static let thresholdNote =
        "Once per threshold per period. A warning that fires twice is one a person turns off."

    /// The absent-ceiling explanation, drawn where no budget is set.
    public static let noCeilingNote =
        "No budget is not a budget of zero. Leaving this empty means runs using this key are "
            + "never refused for spend; the ledger still records every reservation."

    // MARK: - What gets written

    public enum Invalid: Error, Equatable, Sendable {
        case notANumber(String)
        case negative
        case aboveMaximum

        public var message: String {
            switch self {
            case let .notANumber(raw):
                return raw.trimmingCharacters(in: .whitespaces).isEmpty
                    ? "Type an amount, or press Clear this budget to remove the ceiling."
                    : "`\(raw)` is not an amount. Nothing was changed."
            case .negative:
                return "A budget cannot be negative. Nothing was changed."
            case .aboveMaximum:
                return "A budget is capped at \(Money.format(BudgetEditorModel.maximumLimitCents)). "
                    + "Nothing was changed and the old ceiling still applies."
            }
        }
    }

    /// `MAX_LIMIT_CENTS`. Restated here rather than reached for across a target
    /// boundary — `BudgetLimitStoreTests` pins the two to each other and both to
    /// the TypeScript literal, so the restatement cannot become a second opinion.
    public static let maximumLimitCents = 100_000_000

    /// The typed amount, in whole cents.
    public static func cents(from text: String) -> Result<Int, Invalid> {
        let stripped = text
            .replacingOccurrences(of: "$", with: "")
            .replacingOccurrences(of: ",", with: "")
            .replacingOccurrences(of: " ", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !stripped.isEmpty else { return .failure(.notANumber(text)) }
        // The shape is checked BEFORE the parse, because `Decimal(string:)` reads
        // as far as it understands and stops: `"1.2.3"` returns `1.2` and
        // `"25abc"` returns `25`. A typo would become a ceiling silently, and a
        // silent ceiling is one a run is refused against for a reason nobody can
        // see. Found by the suite, not by review.
        guard isPlainAmount(stripped) else { return .failure(.notANumber(text)) }
        guard let value = Decimal(string: stripped), value.isFinite else {
            return .failure(.notANumber(text))
        }
        guard value >= 0 else { return .failure(.negative) }

        var scaled = value * 100
        var rounded = Decimal()
        NSDecimalRound(&rounded, &scaled, 0, .plain)
        let cents = (rounded as NSDecimalNumber).intValue
        guard cents <= maximumLimitCents else { return .failure(.aboveMaximum) }
        return .success(cents)
    }

    /// Digits, an optional leading minus, and at most one decimal point with at
    /// least one digit on each side of it.
    ///
    /// Deliberately not a `NumberFormatter`: a locale-aware parse would accept a
    /// grouping character as a decimal separator, so `"1,5"` would be one and a
    /// half euros on one Mac and fifteen dollars on another, for the same typed
    /// string and the same account.
    private static func isPlainAmount(_ text: String) -> Bool {
        var body = Substring(text)
        if body.hasPrefix("-") { body = body.dropFirst() }
        guard !body.isEmpty else { return false }

        let parts = body.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 2 else { return false }
        guard parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isNumber) }) else { return false }
        return true
    }

    /// `2500` → `$25.00`. The card writes two places and so does the field it
    /// opens, so a person sees the same number in both.
    public static func amountText(_ cents: Int) -> String {
        Money.format(cents, .exact)
    }

    /// The intent payload for a save.
    ///
    /// Four keys, and none of them is a secret — `VaultDepositTests` pins the
    /// whole payload vocabulary for exactly that reason. The threshold is written
    /// as a fraction because that is what `warnThresholdSchema` carries.
    public func savePayload(amount: String, threshold: Double) -> Result<[String: String], Invalid> {
        Self.cents(from: amount).map { cents in
            [
                IntentPayload.provider: descriptor.id,
                IntentPayload.limitCents: String(cents),
                IntentPayload.warnThreshold: String(threshold),
                IntentPayload.period: BudgetPeriod.calendarMonth.rawValue,
            ]
        }
    }

    /// The payload for `Clear this budget`. A ceiling of zero **removes** the row
    /// — the store keeps one representation of "no budget", so `limits()` can
    /// never produce a ceiling nobody meant.
    public var clearPayload: [String: String] {
        [
            IntentPayload.provider: descriptor.id,
            IntentPayload.limitCents: "0",
            IntentPayload.warnThreshold: String(warnThreshold),
            IntentPayload.period: BudgetPeriod.calendarMonth.rawValue,
        ]
    }

    // MARK: - The accent budget, declared

    /// **Zero**, like the screen it opens over.
    ///
    /// `KeysBudgetsModel.accentBudget` spends none because a breached card
    /// already carries an `--error` border and wash, and a filled proof-red
    /// beside it would ask the reader to rank two reds. A sheet drawn over that
    /// screen inherits the argument exactly: `Save budget` is `--ink` filled,
    /// which is emphasis without alarm, and setting a ceiling is not an alarming
    /// act.
    public var accentBudget: AccentBudget { AccentBudget() }
}
