import Foundation
import DossierKit

/// The Credits section, decided.
///
/// Every choice the view makes is taken here so `swift test` can assert it
/// directly — the same split `KeysBudgetsModel`, `LedgerModel` and
/// `PopoverModel` use.
///
/// **Nothing in this file formats anything.** Every string comes from
/// `DossierKit`, which is pinned to `packages/contract` by a shared fixture
/// table, because one account's Credits panel must read the same on the Mac and
/// on the web. A model that assembled its own sentences would satisfy that only
/// until somebody edited one of the two.
///
/// **What this type deliberately does NOT have** is as load-bearing as what it
/// does. There is no `isEnabled`, no `disabledReason`, and no balance on the
/// gated case — not as a zero, not as a `nil`, but absent. The brief's first
/// criterion is that a non-subscriber "sees why credits are unavailable, not
/// just a disabled control", and a model carrying a balance plus a boolean is
/// exactly the shape that produces the greyed-out button. The view cannot render
/// one because the model cannot describe one — the same discipline that gives
/// `MeterStyle` no red case and `LedgerModel` no progress figure.
public enum CreditsModel: Equatable, Sendable {
    case entitled(Open)
    case notSubscribed(Gated)
    /// Before anything has been fetched, or while offline.
    ///
    /// Distinct from `notSubscribed`, and the distinction is the point: telling
    /// somebody their plan does not include credits, when the truth is that we
    /// have not asked yet, is a claim about their account we have no basis for.
    case unloaded

    public struct Open: Equatable, Sendable {
        /// `$24.80`. Exact, always — a balance is a fact, not a band.
        public let balance: String
        /// `≈ 8–24 fast runs, or 3–8 max runs`. A band, because it is a forecast
        /// about future spend, and DESIGN.md's "costs are estimate bands, never
        /// quotes" governs everything before spend.
        public let runsEstimate: String
        public let topUps: [TopUpOption]
        /// The mock's own sentence, under a hairline on the balance card.
        public let spendRule: String
        /// Expiry and refundability, stated on the panel rather than in terms
        /// somebody discovers at the point of complaining.
        public let termsNote: String

        public init(
            balance: String,
            runsEstimate: String,
            topUps: [TopUpOption],
            spendRule: String,
            termsNote: String
        ) {
            self.balance = balance
            self.runsEstimate = runsEstimate
            self.topUps = topUps
            self.spendRule = spendRule
            self.termsNote = termsNote
        }
    }

    public struct Gated: Equatable, Sendable {
        /// Never blank. This is the whole of "stated, not disabled".
        public let reason: String
        /// Both prices, always. APPS-00 requires the App Store's higher one to
        /// be disclosed rather than hidden.
        public let plans: [PlanPrice]
        public let appleNote: String
        /// The one action, and it is a link out rather than a purchase.
        public let action: String

        public init(reason: String, plans: [PlanPrice], appleNote: String, action: String) {
            self.reason = reason
            self.plans = plans
            self.appleNote = appleNote
            self.action = action
        }
    }

    public init(view: CreditsView) {
        switch view {
        case let .entitled(open):
            self = .entitled(
                Open(
                    balance: open.balanceText,
                    runsEstimate: open.runsEstimate,
                    topUps: open.topUps,
                    spendRule: open.spendRule,
                    termsNote: open.termsNote
                )
            )
        case let .notSubscribed(gated):
            self = .notSubscribed(
                Gated(
                    reason: gated.reason,
                    plans: gated.plans,
                    appleNote: gated.appleNote,
                    action: gated.action
                )
            )
        }
    }

    /// Whether the section has been read at all.
    public var hasLoaded: Bool {
        if case .unloaded = self { return false }
        return true
    }

    /// Whether this model would render a gate with nothing to read.
    ///
    /// The acceptance criterion is a claim about every render path, and a claim
    /// about every path is only checkable if there is one function that can be
    /// asked. This is that function; a test drives it, and drives it with a
    /// deliberately blank reason to prove it can actually fail.
    public var hasUnexplainedGate: Bool {
        guard case let .notSubscribed(gated) = self else { return false }
        return gated.reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// How many filled proof-red buttons this section would paint.
    ///
    /// DESIGN.md allows one per viewport and this screen spends it on the
    /// largest top-up. The gated case paints none: `See plans` is ink, because
    /// the accent is not for an upsell.
    public var filledAccents: Int {
        guard case let .entitled(open) = self else { return 0 }
        return open.topUps.filter { $0.emphasis == .primary }.count
    }
}
