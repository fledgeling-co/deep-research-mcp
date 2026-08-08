import Foundation

// DESIGN.md names nine rules that review gates on and that are easy to break. The
// types in this file exist so that four of them cannot be broken at all: there is
// no value to construct that expresses the violation. The remaining five are
// decisions with a single sanctioned answer, asserted in `DesignRuleTests`.

// MARK: - A breached budget is NEVER a filled red bar

/// How a budget meter is painted.
///
/// DESIGN.md §7 calls the breached-budget bar "the single easiest thing to get
/// wrong" — `--error` is close enough to `--proof` by family to read as a second
/// red moment. **There is deliberately no red-filled case here.** A meter at or
/// over its ceiling returns `.hatched`, and carries its role by icon, label and
/// `--error-wash` instead.
public enum MeterStyle: Equatable, Sendable {
    /// A hairline track with an ink fill. `fraction` is clamped to 0...1.
    case inkFill(Double)
    /// At or over the ceiling: a hatched ink fill, never a red one.
    case hatched
}

/// The tone a budget row carries. Distinct from `MeterStyle` because the *row* may
/// go red-washed while the *bar* must not go red-filled.
public enum BudgetTone: String, Equatable, Sendable {
    case normal
    case warning
    case breached
}

public struct BudgetPresentation: Equatable, Sendable {
    public let style: MeterStyle
    public let tone: BudgetTone
    /// Fraction of the limit spent, unclamped, for the mono `$spent / $limit` pair.
    public let fraction: Double

    /// DESIGN.md §7 and the macOS mock: warn on approach, not only on breach.
    /// The mock warns at 80% and shows a breached card at 100%.
    public static let warningThreshold: Double = 0.8

    public static func resolve(spent: Decimal, limit: Decimal) -> BudgetPresentation {
        guard limit > 0 else {
            // No limit set is not a breach — it is an absent budget. Show an empty
            // ink track rather than inventing a ceiling.
            return BudgetPresentation(style: .inkFill(0), tone: .normal, fraction: 0)
        }
        let raw = (spent as NSDecimalNumber).doubleValue / (limit as NSDecimalNumber).doubleValue
        if raw >= 1 {
            return BudgetPresentation(style: .hatched, tone: .breached, fraction: raw)
        }
        let tone: BudgetTone = raw >= warningThreshold ? .warning : .normal
        return BudgetPresentation(style: .inkFill(min(max(raw, 0), 1)), tone: tone, fraction: raw)
    }
}

// MARK: - Costs are estimate BANDS, never quotes

/// An estimated cost.
///
/// DESIGN.md §7 and the engine's own rule: cost is always an estimate band and the
/// UI "must not quietly harden it into a number". **There is deliberately no
/// exact-value initialiser.** A free run is `.free`, which is a fact rather than an
/// estimate; everything else has a low and a high.
public enum CostBand: Equatable, Sendable {
    case free
    case range(low: Decimal, high: Decimal)

    public static func estimate(low: Decimal, high: Decimal) -> CostBand {
        .range(low: min(low, high), high: max(low, high))
    }

    /// `"$0"` / `"~$3–7"`. En dash, and the currency mark sits on the low end only,
    /// exactly as the macOS mock writes it (`~$3–7`, `~$1–3`) — not `~$3–$7`.
    public var formatted: String {
        switch self {
        case .free:
            return "$0"
        case let .range(low, high):
            return "~\(Self.money(low))–\(Self.amount(high))"
        }
    }

    private static func money(_ value: Decimal) -> String { "$\(amount(value))" }

    private static func amount(_ value: Decimal) -> String {
        let whole = (value as NSDecimalNumber).doubleValue
        if whole == whole.rounded() {
            return "\(Int(whole))"
        }
        return String(format: "%.2f", whole)
    }
}

// MARK: - No fake progress percentages

/// The observable progress of a run.
///
/// DESIGN.md §5: "A 4–60 minute job that fakes a percentage is lying." **This type
/// deliberately exposes no fraction, percentage or estimated-completion property.**
/// Progress is a pulsing dot, an elapsed counter, and member counts.
public struct RunProgress: Equatable, Sendable {
    public let elapsed: TimeInterval
    public let running: Int
    public let done: Int
    public let retrying: Int

    public init(elapsed: TimeInterval, running: Int, done: Int, retrying: Int) {
        self.elapsed = elapsed
        self.running = running
        self.done = done
        self.retrying = retrying
    }

    /// A retrying member is a warning, not a failure — it parks and resumes when
    /// capacity frees. (Carried from lifeline: every cause but one is temporary.)
    public var needsAttention: Bool { retrying > 0 }
}

// MARK: - An unavailable runner stays visible, disabled, with the reason stated

/// DESIGN.md §7: "the reason is the actionable part". The `unavailable` case
/// **requires** a reason, so a disabled runner cannot be rendered silently.
public enum RunnerAvailability: Equatable, Sendable {
    case available
    case unavailable(reason: String)

    /// Always false for `unavailable` — the row is disabled, never hidden.
    public var isHidden: Bool { false }

    public var reason: String? {
        switch self {
        case .available: return nil
        case let .unavailable(reason): return reason
        }
    }
}

// MARK: - An unreachable machine is dimmed, never hidden

public enum DeviceReachability: String, Equatable, Sendable, Codable {
    case reachable
    case unreachable
}

/// How a fleet row is painted. **There is deliberately no `.hidden` case** —
/// DESIGN.md §7: "a fleet that silently drops a machine is how a user concludes the
/// product is broken."
public enum DevicePresentation: String, Equatable, Sendable {
    case normal
    case dimmed

    public static func resolve(_ reachability: DeviceReachability) -> DevicePresentation {
        switch reachability {
        case .reachable: return .normal
        case .unreachable: return .dimmed
        }
    }
}

// MARK: - One proof-red FILLED moment per viewport

/// Counts the filled-red moments a surface declares.
///
/// DESIGN.md §2: one filled proof-red per viewport — the primary action *or* the
/// active state, never both. Red text, rules and washes are exempt; only fills
/// count. Each shell surface declares its budget and `DesignRuleTests` asserts the
/// count is exactly one.
public struct AccentBudget: Equatable, Sendable {
    public private(set) var filledRedMoments: [String]

    public init() { filledRedMoments = [] }

    public mutating func declareFilledRed(_ element: String) {
        filledRedMoments.append(element)
    }

    public var isWithinBudget: Bool { filledRedMoments.count <= 1 }
    public var isFullySpent: Bool { filledRedMoments.count == 1 }
}

// MARK: - The dark terminal block appears only where a run is executing

/// A marker that can only be produced by a surface that actually executes a run.
///
/// DESIGN.md's own self-critique names the terminal block as "the most likely thing
/// to metastasise". The shell executes nothing, so it can never obtain one of these
/// and therefore can never paint the block. `DOS-run-lifecycle` will vend it.
public struct RunSurfaceToken: Sendable {
    /// Deliberately unreachable from the shell: the initialiser is private and this
    /// module vends no factory. `DOS-run-lifecycle` adds one in its own module when
    /// it has an actually-executing run to depict.
    private init() {}
}
