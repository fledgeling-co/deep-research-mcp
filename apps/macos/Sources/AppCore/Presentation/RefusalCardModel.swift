import Foundation

/// The mock's `#blocked` card, decided.
///
/// Two states reach it and they are not the same state: a run that **was**
/// refused, and a run that **would be** if the button were pressed. Each is
/// reachable from its own place — the run, and the composer — and each says which
/// of the two it is in its chip. They share this type so there is one
/// implementation of the treatment rather than a second path that "also shows
/// refusals".
///
/// ## Nothing here is red-filled, and nothing here is a run
///
/// The card is an `--error` border and wash with a labelled chip; every control on
/// it is ghost or text. `accentBudget` declares **zero** filled proof-red moments,
/// for the reason `KeysBudgetsModel` declares zero: an `--error` wash and a filled
/// `--proof` in one frame asks the reader to rank two reds, and the one that
/// matters loses.
///
/// It also carries no lines and no run id, so a view built from it cannot reach
/// `RunTerminalBlock` — the same structural guard that type already applies by
/// taking a whole run rather than a list of strings.
public struct RefusalCardModel: Equatable, Sendable {

    /// Which of the two states this is.
    public enum Moment: Equatable, Sendable {
        /// A run that was refused. Nothing spawned and nothing was charged.
        case refused
        /// A run that has not been asked for yet, and would be refused if it were.
        case wouldBeRefused

        public var chipTitle: String {
            switch self {
            case .refused: return "✕ Refused"
            case .wouldBeRefused: return "✕ Would be refused"
            }
        }
    }

    /// One way out. A value rather than a closure so the suite asserts which are
    /// offered without rendering anything, and so `raiseLimit` carries the
    /// provider it would open rather than the view guessing.
    public enum WayOut: Equatable, Sendable, Identifiable {
        case raiseLimit(providerId: String, providerLabel: String)
        /// The mock's panel wording is *Run without OpenAI*. A Mac run has
        /// exactly one member — `StartRequestFactory`: *"inventing four more
        /// members here would put a panel in the ledger that never ran"* — so
        /// there is nothing to run without, and the honest control takes the
        /// person back to the choice they can actually change.
        case chooseAnotherRunner
        /// Offered only when the writer named a reset. A date nobody computed is
        /// not a way out.
        case wait(resetLabel: String)

        public var id: String {
            switch self {
            case let .raiseLimit(providerId, _): return "raise-\(providerId)"
            case .chooseAnotherRunner: return "choose"
            case let .wait(label): return "wait-\(label)"
            }
        }

        public var title: String {
            switch self {
            case .raiseLimit: return "Raise the limit"
            case .chooseAnotherRunner: return "Choose a different runner"
            case let .wait(label): return "Wait until \(label)"
            }
        }

        /// `wait` is the only one that changes nothing, so it is the only text
        /// button. The other two are ghost — never filled, and never red.
        public var isTertiary: Bool {
            if case .wait = self { return true }
            return false
        }
    }

    public let moment: Moment
    public let refusal: RunRefusal

    public init(moment: Moment, refusal: RunRefusal) {
        self.moment = moment
        self.refusal = refusal
    }

    public var chipTitle: String { moment.chipTitle }
    public var headline: String { refusal.headline }
    public var detail: String { refusal.detail }

    public var waysOut: [WayOut] {
        var out: [WayOut] = []
        if !refusal.providerId.isEmpty {
            out.append(.raiseLimit(
                providerId: refusal.providerId, providerLabel: refusal.providerLabel
            ))
        }
        out.append(.chooseAnotherRunner)
        if !refusal.resetLabel.isEmpty {
            out.append(.wait(resetLabel: refusal.resetLabel))
        }
        return out
    }

    /// Which provider's editor `Raise the limit` opens. Nil when the refusal
    /// named none, in which case the control is not offered at all.
    public var raiseLimitProvider: String? {
        refusal.providerId.isEmpty ? nil : refusal.providerId
    }

    /// The screen-reader sentence. The chip, the headline and the detail read as
    /// one thing, because they are one statement split across three lines.
    public var accessibilityLabel: String {
        "\(chipTitle). \(headline). \(detail)"
    }

    // MARK: - The accent budget, declared

    /// **Zero.** See the type's own note: an `--error` wash and a filled
    /// `--proof` in one frame ask the reader to rank two reds.
    public var accentBudget: AccentBudget { AccentBudget() }
}
