import Foundation

/// The Keys & budgets screen, decided.
///
/// Every choice the view makes is taken here so `swift test` can assert it
/// directly — the same split `PopoverModel` uses. In particular the rule
/// DESIGN.md §7 calls the single easiest thing on this screen to get wrong (a
/// meter at its ceiling is never a filled red bar) is a value on this type, not
/// a branch inside a `body`.
public struct KeysBudgetsModel: Equatable, Sendable {
    public let rows: [Row]

    public init(rows: [Row]) { self.rows = rows }

    /// One provider: its key, its ceiling and what the card should say.
    public struct Row: Equatable, Sendable, Identifiable {
        public let descriptor: ProviderDescriptorLite
        public let presence: KeyPresence
        /// Nil when no ceiling is set — an absent budget, not a zero one.
        public let budget: StatusSnapshot.Budget?
        public let presentation: BudgetPresentation

        public var id: String { descriptor.id }

        public init(
            descriptor: ProviderDescriptorLite,
            presence: KeyPresence,
            budget: StatusSnapshot.Budget?
        ) {
            self.descriptor = descriptor
            self.presence = presence
            self.budget = budget
            self.presentation = budget.map { BudgetPresentation.resolve(spent: $0.spent, limit: $0.limit) }
                ?? BudgetPresentation.resolve(spent: 0, limit: 0)
        }

        public var hasBudget: Bool {
            guard let budget else { return false }
            return budget.limit > 0
        }

        public var tone: BudgetTone { hasBudget ? presentation.tone : .normal }

        /// The card's chip. A glyph and a word, never colour alone (DESIGN.md §2).
        public var chip: Chip {
            if tone == .breached { return Chip(title: "✕ Over budget", tone: .error) }
            if tone == .warning {
                return Chip(title: "\(percentUsed)% used", tone: .warning)
            }
            return presence.isSet ? Chip(title: "Set", tone: .ok) : Chip(title: "Not set", tone: .neutral)
        }

        public struct Chip: Equatable, Sendable {
            public let title: String
            public let tone: ChipTone
        }

        public enum ChipTone: Equatable, Sendable { case neutral, ok, warning, error }

        /// The whole number of percent spent, in DECIMAL arithmetic.
        ///
        /// Not `Int(fraction * 100)`. `17.40 / 20` is `0.869999…` in binary, so
        /// that expression yields **86** here and **87** in JavaScript for the
        /// same budget — two clients printing different percentages for the same
        /// key. The shared fixture table caught exactly that, and the fix is to
        /// divide in `Decimal`, which is exact for money.
        public var percentUsed: Int {
            guard let budget, budget.limit > 0 else { return 0 }
            var raw = budget.spent * 100 / budget.limit
            var floored = Decimal()
            NSDecimalRound(&floored, &raw, 0, .down)
            return (floored as NSDecimalNumber).intValue
        }

        /// `$41.20 / $60.00` — the card pads to two places, per the mock.
        public var pair: String {
            guard let budget else { return "" }
            return "\(Self.money(budget.spent)) / \(Self.money(budget.limit))"
        }

        /// The mono sentence under a warned or breached meter. Nil when normal.
        public var statusLine: String? {
            guard let budget, hasBudget else { return nil }
            switch tone {
            case .breached:
                return "Ceiling reached. Runs using this key are refused until "
                    + "\(Self.resetLabel(after: budget.period)), or raise the limit."
            case .warning:
                let remaining = max(0, budget.limit - budget.spent)
                return "\(Self.money(remaining)) left — a max run would be refused."
            case .normal:
                return nil
            }
        }

        /// `Warn at 80% · email + push`, stated on the row rather than hidden in
        /// settings: a threshold you cannot see is one you cannot trust to fire.
        public var warnFootnote: String? {
            guard hasBudget else { return nil }
            return "Warn at \(Int(BudgetPresentation.warningThreshold * 100))% · email + push"
        }

        /// The primary control's title. Never a filled red button — see `accentBudget`.
        public var editTitle: String {
            if !hasBudget { return "Set a budget" }
            return tone == .breached ? "Raise limit" : "Edit budget"
        }

        /// The ceiling in whole cents, for the editor that writes the next one.
        ///
        /// In `Decimal`, for the reason `percentUsed` is: `$17.40` is not
        /// representable in binary, so `Double(limit) * 100` is `1739.9999…` and
        /// truncates to a ceiling one cent below the one a person set. This is
        /// the number an intent carries and a run is refused against.
        public var limitCents: Int {
            guard let budget else { return 0 }
            var scaled = budget.limit * 100
            var rounded = Decimal()
            NSDecimalRound(&rounded, &scaled, 0, .plain)
            return (rounded as NSDecimalNumber).intValue
        }

        /// `1 Sep` — when the period this budget counts over rolls over.
        public var resetLabel: String {
            guard let budget else { return "" }
            return Self.resetLabel(after: budget.period)
        }

        static func money(_ value: Decimal) -> String {
            let double = (value as NSDecimalNumber).doubleValue
            return String(format: "$%.2f", double)
        }

        static func resetLabel(after period: String) -> String {
            // The writer supplies the period label; the reset is the month after
            // it. A period the shell cannot name renders as the period itself
            // rather than as an invented date.
            let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                          "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
            let head = String(period.prefix(3))
            guard let index = months.firstIndex(of: head) else { return "the period resets" }
            return "1 \(months[(index + 1) % 12])"
        }
    }

    /// Build the screen from what this Mac holds and what the writer reported.
    public static func build(
        presence: [KeyPresence],
        budgets: [StatusSnapshot.Budget],
        providers: [ProviderDescriptorLite] = ProviderDescriptorLite.all
    ) -> KeysBudgetsModel {
        let presenceByProvider = Dictionary(uniqueKeysWithValues: presence.map { ($0.provider, $0) })
        // Keyed by provider id rather than by the budget's own id: a budget row
        // belongs to a key, and matching on anything else is how a second key's
        // ceiling ends up drawn on the first key's card.
        var budgetsByProvider: [String: StatusSnapshot.Budget] = [:]
        for budget in budgets {
            budgetsByProvider[budget.provider.lowercased().replacingOccurrences(of: " ", with: "")] = budget
        }

        // Every provider, always. The mock's fourth card is a dashed "not set"
        // row with a Get a key link, and dropping it would leave a stranger with
        // no way to add a second key.
        let rows = providers.map { descriptor -> Row in
            Row(
                descriptor: descriptor,
                presence: presenceByProvider[descriptor.id]
                    ?? KeyPresence(provider: descriptor.id, maskedKey: nil),
                budget: budgetsByProvider[descriptor.id]
                    ?? budgetsByProvider[descriptor.label.lowercased().replacingOccurrences(of: " ", with: "")]
            )
        }
        return KeysBudgetsModel(rows: rows)
    }

    /// **Zero.**
    ///
    /// DESIGN.md §2 allows one filled proof-red moment per viewport, and this
    /// screen spends none: every control on the mock's Keys & budgets section is
    /// a text or ghost button. That matters more here than elsewhere, because
    /// the breached card already carries an `--error` border and wash — a filled
    /// proof-red beside it would ask the reader to rank two reds and the breach
    /// would lose.
    public var accentBudget: AccentBudget { AccentBudget() }

    /// The tightest budgets first, for the popover and the widgets.
    public var tightestFirst: [Row] {
        let rank: [BudgetTone: Int] = [.breached: 0, .warning: 1, .normal: 2]
        return rows
            .filter(\.hasBudget)
            .sorted { lhs, rhs in
                let left = rank[lhs.tone] ?? 2
                let right = rank[rhs.tone] ?? 2
                if left != right { return left < right }
                return lhs.presentation.fraction > rhs.presentation.fraction
            }
    }

    /// True when nothing is keyed and nothing is budgeted — the mock's empty state.
    public var isEmpty: Bool {
        rows.allSatisfy { !$0.presence.isSet && !$0.hasBudget }
    }
}
