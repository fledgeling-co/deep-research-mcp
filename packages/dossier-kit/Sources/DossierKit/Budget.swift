import Foundation

/// Per-key budgets — the Swift half of `packages/contract/src/budget.ts`.
///
/// Four provider keys is four independent budgets. This file carries the rules
/// the phone and the Mac need to render and to decide with, and it is pinned to
/// the TypeScript implementation by a shared fixture table
/// (`packages/contract/src/budget.fixtures.json`) rather than by each side
/// testing itself. Drift on either side fails the other side's suite.
///
/// The Mac is the keyholder: it can refuse a run before it starts, with no
/// server involved, and it must reach the same verdict `apps/api` would. Two
/// implementations of a spending limit that disagree is not an inconsistency,
/// it is a way to spend money the user said not to spend.

// MARK: - Money

/// Currency as integer minor units, matching the wire.
///
/// The JSON contract is integer cents; `Decimal` is used for display arithmetic
/// because `StatusSnapshot.Budget` already does and because a binary float has
/// no business holding a currency value.
public typealias Cents = Int

public enum Money {
    /// `4120` -> `$41.20`; in `compact` form `6000` -> `$60`.
    ///
    /// Both forms are in the mocks and they are not interchangeable: the macOS
    /// card writes `$41.20 / $60.00`, while the popover, the iOS Spend tab and
    /// the medium widget all write `$41.20 / $60`.
    public enum Form: Sendable { case compact, exact }

    public static func format(_ cents: Cents, _ form: Form = .exact) -> String {
        let negative = cents < 0
        let abs = Swift.abs(cents)
        let whole = abs / 100
        let fraction = abs % 100
        let sign = negative ? "-" : ""
        if form == .compact && fraction == 0 { return "\(sign)$\(whole)" }
        return "\(sign)$\(whole).\(String(format: "%02d", fraction))"
    }

    public static func pair(spent: Cents, limit: Cents, _ form: Form = .exact) -> String {
        "\(format(spent, form)) / \(format(limit, form))"
    }

    /// Dollars into cents, rounding AWAY FROM ZERO.
    ///
    /// The rounding direction is the safe one: a fractional cent in a ceiling
    /// check rounds towards refusing, never towards spending money the budget
    /// did not have.
    public static func centsFromUsd(_ usd: Double) -> Cents {
        guard usd.isFinite, usd > 0 else { return 0 }
        return Int((usd * 100 - 1e-9).rounded(.up))
    }
}

// MARK: - Providers

public enum ProviderId: String, Codable, CaseIterable, Sendable {
    case gemini, perplexity, openai, xai, vercel
}

public struct ProviderDescriptor: Sendable, Equatable {
    public let id: ProviderId
    public let label: String
    /// Where a stranger goes to get one. DESIGN.md §7: a row without this is a
    /// dead-ended empty state, because a stranger with no key is the common case.
    public let consoleURL: String
    public let keyPrefix: String
    public let optionalNote: String?
}

public enum Providers {
    public static let all: [ProviderDescriptor] = [
        .init(id: .gemini, label: "Google Gemini",
              consoleURL: "https://aistudio.google.com/apikey",
              keyPrefix: "sk-", optionalNote: nil),
        .init(id: .perplexity, label: "Perplexity",
              consoleURL: "https://www.perplexity.ai/settings/api",
              keyPrefix: "pplx-", optionalNote: nil),
        .init(id: .openai, label: "OpenAI",
              consoleURL: "https://platform.openai.com/api-keys",
              keyPrefix: "sk-proj-", optionalNote: nil),
        .init(id: .xai, label: "xAI",
              consoleURL: "https://console.x.ai",
              keyPrefix: "xai-",
              optionalNote: "Needed only for live X search. Everything else works without it."),
        .init(id: .vercel, label: "Vercel AI Gateway",
              consoleURL: "https://vercel.com/account/tokens",
              keyPrefix: "vck_",
              optionalNote: "Only needed to run through the AI SDK rather than a signed-in CLI."),
    ]

    public static func descriptor(_ id: ProviderId) -> ProviderDescriptor {
        // `all` covers the enum exhaustively; the crash is the assertion that
        // says so and it fires in a test, not in a shipped build.
        guard let found = all.first(where: { $0.id == id }) else {
            preconditionFailure("No descriptor for provider \(id.rawValue)")
        }
        return found
    }
}

// MARK: - Key masking

public enum KeyMask {
    /// Total rendered width, whatever the real key's length.
    ///
    /// DESIGN.md §7: "the rest as a fixed bullet run". *Fixed* is a security
    /// property rather than a layout one — a run whose length tracked the key's
    /// would publish that length to anyone reading a screenshot.
    public static let width = 23
    private static let bullet = "•"

    /// `sk-••••••••••••••••3f9a`. Never the key.
    public static func mask(_ key: String, prefix: String) -> String {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let last4 = trimmed.count >= 4
            ? String(trimmed.suffix(4))
            : String(repeating: bullet, count: 4 - trimmed.count) + trimmed
        let bullets = Swift.max(4, width - prefix.count - last4.count)
        return prefix + String(repeating: bullet, count: bullets) + last4
    }
}

// MARK: - Key storage

/// Where the key material for a provider actually is — the mirror of
/// `keyStorageStateSchema`.
///
/// `heldInCloud` has a producer since `DOS-key-vault`: the server-side vault,
/// reached by one explicit disclosed deposit per key. It is the ONLY state a
/// cloud run can spend from, because it is the only one the server can open —
/// see `Funding.isReachable(_:from:)`.
///
/// Read by `Funding.source(for:execution:entitled:)`. That function used to
/// take no execution and treat every non-`absent` state as paying, which was
/// wrong in two directions at once and is described on the function itself.
///
/// **`synced` was missing until `DOS-ios-shell` needed to decode a budgets
/// response.** `keyStorageStateSchema` in `packages/contract` has carried four
/// states since `DOS-cloud-sync` — a key sealed into the account with the user's
/// passphrase is neither on one machine nor in our custody — and this mirror had
/// three. Nothing failed on the Mac, which never decodes that field from the
/// wire; on the phone the whole `GET /v1/budgets` response failed to decode the
/// moment any one provider's key was synced, taking every other provider's
/// budget down with it. `KeyStorageParityTests` now pins the two lists together
/// so the next addition cannot drift the same way.
public enum KeyStorageState: String, Codable, Sendable, CaseIterable {
    case absent
    case heldLocally = "held-locally"
    /// Held for cloud execution, in a form **we can open**, because a sandbox
    /// has to make the paid call with it. The opposite posture to `synced`, and
    /// the labels below are written so the two can never read alike.
    case heldInCloud = "held-in-cloud"
    /// Sealed in the account with the user's own passphrase. Only a device that
    /// holds the passphrase can open it — which is why a surface that shows this
    /// state says where the key is rather than showing one.
    case synced
}

extension KeyStorageState {
    /// Where the key sits AND who can read it, in the contract's own words.
    ///
    /// Both halves, always. `heldInCloud` used to read "in the cloud" on every
    /// surface, and a person who had read the sync disclosure — "we store the
    /// sealed box and cannot open it" — would take that as the same posture.
    /// They are opposite postures, and the sentence has to carry the difference
    /// or the label is doing the misleading.
    ///
    /// Pinned to `keyLocationLabel` in `packages/contract/src/budget.ts` by
    /// `KeyStorageParityTests`.
    public var locationLabel: String {
        switch self {
        case .absent: return "no key set"
        case .heldLocally: return "on this device"
        case .heldInCloud: return "held for cloud runs — we can read it"
        case .synced: return "sealed in your account — we cannot read it"
        }
    }

    /// The rank used when a key is in more than one place at once.
    ///
    /// One enum, one question, and the question is **the most consequential
    /// place money can be spent from**. Mirrors `strongestKeyState`.
    var rank: Int {
        switch self {
        case .absent: return 0
        case .heldLocally: return 1
        case .synced: return 2
        case .heldInCloud: return 3
        }
    }

    /// The strongest of several states. Order-independent, so two call sites
    /// cannot disagree.
    public static func strongest(_ states: KeyStorageState...) -> KeyStorageState {
        states.max(by: { $0.rank < $1.rank }) ?? .absent
    }
}

// MARK: - Position

/// How the meter is painted. **There is deliberately no red-filled case.**
///
/// DESIGN.md §7 calls the breached bar the single easiest thing on this screen
/// to get wrong: `--error` is close enough to `--proof` by family to read as a
/// second red moment, and the accent budget allows one per viewport. A meter at
/// or over its ceiling is `hatched`, and the breach carries its role by hatch,
/// icon, label and wash.
public enum BudgetMeterStyle: String, Sendable, Equatable {
    case inkFill = "ink-fill"
    case hatched
}

public enum BudgetTone: String, Sendable, Equatable {
    case normal, warning, breached
}

public struct BudgetPosition: Sendable, Equatable {
    /// Spend over limit, unclamped, so a 250% breach can be stated as one.
    public let fraction: Double
    public let tone: BudgetTone
    public let meter: BudgetMeterStyle
    /// Clamped to 0...1 — what the bar actually draws.
    public let meterFraction: Double
    public let remainingCents: Cents
    public let spentCents: Cents
    public let limitCents: Cents

    /// The mock states `Warn at 80%` on the card; `AppCore`'s own
    /// `BudgetPresentation.warningThreshold` is already 0.8.
    public static let defaultWarnThreshold = 0.8

    /// The whole presentation decision, pure.
    ///
    /// `committedCents` is easy to leave out and expensive to leave out: an
    /// estimate committed before a paid call is money the budget no longer has,
    /// even though nothing has settled.
    public static func resolve(
        limitCents: Cents,
        settledCents: Cents,
        committedCents: Cents,
        warnThreshold: Double = defaultWarnThreshold
    ) -> BudgetPosition {
        let spent = settledCents + committedCents

        guard limitCents > 0 else {
            // No limit set is an ABSENT budget, not a zero one. Inventing a
            // ceiling of zero here would refuse every run on every unbudgeted key.
            return BudgetPosition(fraction: 0, tone: .normal, meter: .inkFill,
                                  meterFraction: 0, remainingCents: 0,
                                  spentCents: spent, limitCents: 0)
        }

        let fraction = Double(spent) / Double(limitCents)
        let remaining = Swift.max(0, limitCents - spent)

        if fraction >= 1 {
            return BudgetPosition(fraction: fraction, tone: .breached, meter: .hatched,
                                  meterFraction: 1, remainingCents: remaining,
                                  spentCents: spent, limitCents: limitCents)
        }
        return BudgetPosition(
            fraction: fraction,
            tone: fraction >= warnThreshold ? .warning : .normal,
            meter: .inkFill,
            meterFraction: Swift.min(Swift.max(fraction, 0), 1),
            remainingCents: remaining,
            spentCents: spent,
            limitCents: limitCents
        )
    }
}

// MARK: - The pre-spend decision

public struct BudgetLimit: Sendable, Equatable {
    public let provider: ProviderId
    public let limitCents: Cents
    public let warnThreshold: Double

    public init(provider: ProviderId, limitCents: Cents,
                warnThreshold: Double = BudgetPosition.defaultWarnThreshold) {
        self.provider = provider
        self.limitCents = limitCents
        self.warnThreshold = warnThreshold
    }
}

public struct ProviderStanding: Sendable, Equatable {
    public let provider: ProviderId
    /// Nil for a key with no ceiling set. An absent budget blocks nothing.
    public let budget: BudgetLimit?
    public let settledCents: Cents
    public let committedCents: Cents
    public let periodResetLabel: String

    public init(provider: ProviderId, budget: BudgetLimit?, settledCents: Cents = 0,
                committedCents: Cents = 0, periodResetLabel: String = "") {
        self.provider = provider
        self.budget = budget
        self.settledCents = settledCents
        self.committedCents = committedCents
        self.periodResetLabel = periodResetLabel
    }
}

public struct SpendRefusal: Sendable, Equatable {
    public let provider: ProviderId
    public let providerLabel: String
    public let estimateLowCents: Cents
    public let estimateHighCents: Cents
    public let remainingCents: Cents
    public let limitCents: Cents
    public let periodResetLabel: String
    /// The sentence the card renders, never reconstructed from a code.
    public let message: String
}

public enum SpendDecision: Sendable, Equatable {
    case allowed(commitments: [(provider: ProviderId, cents: Cents)])
    /// `charged` is structurally absent because it could only ever be false:
    /// nothing ran, so nothing was charged.
    case refused(refusals: [SpendRefusal], message: String)

    public static func == (lhs: SpendDecision, rhs: SpendDecision) -> Bool {
        switch (lhs, rhs) {
        case let (.allowed(a), .allowed(b)):
            return a.count == b.count && zip(a, b).allSatisfy { $0.provider == $1.provider && $0.cents == $1.cents }
        case let (.refused(ar, am), .refused(br, bm)):
            return ar == br && am == bm
        default:
            return false
        }
    }
}

public enum BudgetGuard {
    /// Would this run fit? Decided before the paid call, never after.
    ///
    /// Two rules a re-implementation gets wrong. The estimate charged is the
    /// HIGH end of the band — reserving the low end and then overspending is
    /// exactly the failure this prevents, and the mock's refusal argues the top
    /// against the remainder. And every offending provider is reported, because
    /// a user who raises one limit and is refused again by another reads that as
    /// the product being broken rather than as a second budget doing its job.
    public static func decide(
        standings: [ProviderStanding],
        estimateLowUsd: Double,
        estimateHighUsd: Double,
        requested: [ProviderId]
    ) -> SpendDecision {
        let low = Money.centsFromUsd(estimateLowUsd)
        let high = Money.centsFromUsd(estimateHighUsd)

        var byProvider: [ProviderId: ProviderStanding] = [:]
        for s in standings { byProvider[s.provider] = s }

        var refusals: [SpendRefusal] = []
        var commitments: [(provider: ProviderId, cents: Cents)] = []

        for provider in requested {
            guard let standing = byProvider[provider], let limit = standing.budget, limit.limitCents > 0 else {
                // No standing row, or no ceiling: nothing to refuse.
                commitments.append((provider, high))
                continue
            }

            let position = BudgetPosition.resolve(
                limitCents: limit.limitCents,
                settledCents: standing.settledCents,
                committedCents: standing.committedCents,
                warnThreshold: limit.warnThreshold
            )

            if high > position.remainingCents {
                let label = Providers.descriptor(provider).label
                let lowText = Money.format(low, .compact)
                let highText = Money.format(high, .compact).replacingOccurrences(of: "$", with: "")
                refusals.append(SpendRefusal(
                    provider: provider,
                    providerLabel: label,
                    estimateLowCents: low,
                    estimateHighCents: high,
                    remainingCents: position.remainingCents,
                    limitCents: position.limitCents,
                    periodResetLabel: standing.periodResetLabel,
                    message: "Estimated \(lowText)–\(highText); "
                        + "\(Money.format(position.remainingCents)) of \(Money.format(position.limitCents)) "
                        + "remains this period. Nothing has been charged."
                ))
                continue
            }
            commitments.append((provider, high))
        }

        if refusals.isEmpty { return .allowed(commitments: commitments) }
        return .refused(refusals: refusals, message: headline(for: refusals))
    }

    /// The refusal's headline — *"This run would exceed the OpenAI budget"*.
    ///
    /// Extracted from `decide` and called by it, so there is **one** producer of
    /// this sentence rather than two that agree by inspection. The Mac needs it
    /// on its own: `BudgetSpendAuthority` asks about a single provider and gets a
    /// single `SpendRefusal` back, and the card that renders it has to head the
    /// remainder sentence with the same words `apps/api` would use.
    ///
    /// An empty list returns an empty string rather than a sentence about
    /// nothing. It is unreachable from `decide` — which checks `isEmpty` first —
    /// and a caller holding no refusals has nothing to head.
    public static func headline(for refusals: [SpendRefusal]) -> String {
        guard !refusals.isEmpty else { return "" }
        let names = refusals.map(\.providerLabel)
        let subject: String
        if names.count == 1 {
            subject = "the \(names[0]) budget"
        } else {
            subject = "the \(names.dropLast().joined(separator: ", ")) and \(names[names.count - 1]) budgets"
        }
        return "This run would exceed \(subject)"
    }
}

// MARK: - Warnings: exactly once, per threshold, per period

/// The latch. Not a comparison against a previous value — a latch.
///
/// Comparing this run's fraction against the last one's satisfies "exactly one
/// email and one push" only while runs are ordered and nothing is retried. A
/// persisted latch satisfies it under concurrency, restarts and replays, which
/// is the environment this actually runs in.
public struct BudgetNotice: Sendable, Equatable, Codable {
    /// Which window these latches belong to. Moving it rearms both.
    public var periodStart: Int
    public var warnedAt: Int?
    public var breachedAt: Int?

    public init(periodStart: Int, warnedAt: Int? = nil, breachedAt: Int? = nil) {
        self.periodStart = periodStart
        self.warnedAt = warnedAt
        self.breachedAt = breachedAt
    }
}

public enum NoticeKind: String, Sendable, Equatable {
    case warn, breach
}

public enum BudgetNotifier {
    /// Which notices this position owes, in the order they must be sent.
    ///
    /// Both, when a single expensive run crosses warn and breach together: they
    /// are different facts — "you are close" and "runs are now refused" — and
    /// collapsing them to the second loses the one that was actionable earlier.
    public static func decide(
        position: BudgetPosition,
        notice: BudgetNotice,
        periodStart: Int,
        warnThreshold: Double = BudgetPosition.defaultWarnThreshold
    ) -> [NoticeKind] {
        guard position.limitCents > 0 else { return [] }
        // A stale latch is a cleared latch: the row's period has rolled over
        // and whatever was sent last month says nothing about this one.
        let fresh = notice.periodStart == periodStart
        let warnedAt = fresh ? notice.warnedAt : nil
        let breachedAt = fresh ? notice.breachedAt : nil

        var out: [NoticeKind] = []
        if position.fraction >= warnThreshold && warnedAt == nil { out.append(.warn) }
        if position.fraction >= 1 && breachedAt == nil { out.append(.breach) }
        return out
    }

    /// The latch after `kinds` have been recorded. Written with the spend, not after.
    public static func apply(
        _ notice: BudgetNotice, kinds: [NoticeKind], periodStart: Int, now: Int
    ) -> BudgetNotice {
        let fresh = notice.periodStart == periodStart
        var next = BudgetNotice(
            periodStart: periodStart,
            warnedAt: fresh ? notice.warnedAt : nil,
            breachedAt: fresh ? notice.breachedAt : nil
        )
        for kind in kinds {
            if kind == .warn { next.warnedAt = now }
            if kind == .breach { next.breachedAt = now }
        }
        return next
    }

    /// The message body for both channels.
    ///
    /// One function rather than two: a user who gets the push and the email
    /// should not read two different numbers.
    public static func copy(
        provider: ProviderId, kind: NoticeKind, position: BudgetPosition, periodResetLabel: String
    ) -> (title: String, body: String) {
        let label = Providers.descriptor(provider).label
        if kind == .breach {
            return (
                "\(label) budget reached",
                "\(Money.pair(spent: position.spentCents, limit: position.limitCents)) spent. "
                    + "Runs using this key are refused until \(periodResetLabel), or raise the limit."
            )
        }
        let percent = Int((position.fraction * 100).rounded(.down))
        return (
            "\(label) budget at \(percent)%",
            "\(Money.format(position.remainingCents, .compact)) left of "
                + "\(Money.format(position.limitCents, .compact)) this month. A max run would be refused."
        )
    }
}

// MARK: - Periods

public enum BudgetPeriod: String, Sendable, Equatable, Codable {
    case calendarMonth = "calendar-month"
    case rolling30d = "rolling-30d"
    case providerCycle = "provider-cycle"
}

public struct PeriodWindow: Sendable, Equatable {
    /// Half-open: `[start, end)`. A spend on the boundary belongs to the new
    /// period and is counted exactly once.
    public let start: Date
    public let end: Date
    /// `Aug` — the popover and the card.
    public let label: String
    /// `August` — the medium widget's `Budgets · August`.
    public let longLabel: String
    /// `1 Sep` — the breached card's "refused until 1 Sep".
    public let resetLabel: String
}

public enum BudgetPeriods {
    private static let short = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    private static let long = ["January", "February", "March", "April", "May", "June",
                               "July", "August", "September", "October", "November", "December"]

    /// Only `calendarMonth` ships; the other two are on the wire with no
    /// implementation so adding them later is not a breaking change, and
    /// returning nil makes the gap loud rather than silently monthly.
    public static func window(_ period: BudgetPeriod, now: Date, timeZone: TimeZone) -> PeriodWindow? {
        guard period == .calendarMonth else { return nil }

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.year, .month], from: now)
        guard let month = parts.month,
              let start = calendar.date(from: DateComponents(year: parts.year, month: month, day: 1)),
              let end = calendar.date(byAdding: .month, value: 1, to: start)
        else { return nil }

        let nextMonth = month == 12 ? 1 : month + 1
        return PeriodWindow(
            start: start, end: end,
            label: short[month - 1],
            longLabel: long[month - 1],
            resetLabel: "1 \(short[nextMonth - 1])"
        )
    }
}
