import Foundation

/// Credits — the Swift half of `packages/contract/src/credits.ts`.
///
/// A balance we front, and therefore a balance only a cloud subscriber has.
/// Credits spend **our** provider accounts, so a free user on their own Mac with
/// their own keys has nothing for credits to pay for (APPS-00 § Commercial
/// model).
///
/// Two properties are carried by the types rather than by the views:
///
/// - `CreditsView` is an enum. Its `notSubscribed` case has no balance, no
///   top-up list and no `disabled` flag, and its reason is non-optional — so a
///   greyed-out control with nothing to read is not a value the Mac can hold.
/// - `Funding` is decided per provider, so a keyed provider keeps its own budget
///   and its own refusal, and credits never pay around a ceiling the user set.
///
/// Pinned to the TypeScript side by `packages/contract/src/credits.fixtures.json`,
/// which both suites read. Drift on either side fails the other side's suite.

// MARK: - The sentences, stated once

public enum CreditsText {
    /// Why credits are unavailable, when the entitlement does not say.
    ///
    /// `CloudEntitlement.unavailableReason` is nullable on the wire, and a null
    /// rendered into the gate card is the unexplained gate the brief forbids.
    public static let gateReason =
        "Credits need a cloud subscription, because they spend our provider accounts rather than yours."

    /// On the balance card, under a hairline. The macOS mock's own sentence.
    public static let spendRule = "Credits are spent only when no key of yours covers the run."

    /// Both answers to the brief's open question, in one line on the panel.
    public static let termsNote =
        "Credits do not expire. They are not refundable once bought — they buy provider capacity we pay for."

    public static let appleCutNote =
        "The App Store price carries Apple’s cut. One subscription entitles you on every surface."

    public static let seePlans = "See plans"

    /// Not "0 runs". A balance that cannot buy the cheapest run is a fact about
    /// what to do next, and a zero in a band reads as an arithmetic result.
    public static let notEnoughForARun = "Not enough for a run yet"
}

// MARK: - The balance

/// What is stored, from which everything else is derived.
///
/// Three running totals rather than one balance, for the same reason the budget
/// keeps settled and committed apart: an estimate reserved before a paid call is
/// money the account no longer has, and a single figure cannot tell a user why
/// the number they can spend is lower than the number they bought.
public struct CreditLedger: Codable, Sendable, Equatable {
    /// Everything ever granted by a confirmed payment. Only ever goes up.
    public let grantedCents: Cents
    public let settledCents: Cents
    /// Reserved by runs in flight, at the estimate band's HIGH end.
    public let committedCents: Cents

    public init(grantedCents: Cents, settledCents: Cents, committedCents: Cents) {
        self.grantedCents = grantedCents
        self.settledCents = settledCents
        self.committedCents = committedCents
    }
}

public struct CreditBalance: Codable, Sendable, Equatable {
    /// Granted minus settled. What has been bought and not yet spent.
    public let balanceCents: Cents
    public let committedCents: Cents
    /// Balance minus commitments. **The number a new run is checked against.**
    public let availableCents: Cents
    public let grantedCents: Cents

    public init(balanceCents: Cents, committedCents: Cents, availableCents: Cents, grantedCents: Cents) {
        self.balanceCents = balanceCents
        self.committedCents = committedCents
        self.availableCents = availableCents
        self.grantedCents = grantedCents
    }

    /// The position, pure. Clamped at zero rather than allowed negative: a
    /// commitment is refused before it is written, so a negative available
    /// balance is unreachable, and representing one would only let an
    /// arithmetic slip elsewhere render as a debt the user does not owe.
    public static func of(_ ledger: CreditLedger) -> CreditBalance {
        let balance = max(0, ledger.grantedCents - ledger.settledCents)
        return CreditBalance(
            balanceCents: balance,
            committedCents: ledger.committedCents,
            availableCents: max(0, balance - ledger.committedCents),
            grantedCents: ledger.grantedCents
        )
    }
}

// MARK: - What a balance buys, as a band

public enum Credits {
    /// What a tier costs, canonically — the same two bands the composer's
    /// "Before you spend" card shows. Two copies of a money constant is how the
    /// runs estimate on this screen and the composer's card come to disagree.
    public static let tierEstimates: [RunTier: (lowUsd: Double, highUsd: Double)] = [
        .fast: (1, 3),
        .max: (3, 7),
    ]

    /// `≈ 8–24 fast runs, or 3–8 max runs` — a band, because it is a prediction.
    ///
    /// The balance itself is exact, because it is a fact. What that balance
    /// *buys* is a forecast about future spend, and DESIGN.md's "costs are
    /// estimate bands, never quotes" governs everything before spend.
    public static func runsEstimate(_ availableCents: Cents) -> String {
        var phrases: [String] = []
        // Ordered explicitly rather than by iterating the dictionary: a
        // dictionary has no order, and this string is pinned by fixture.
        for tier in [RunTier.fast, RunTier.max] {
            guard let band = tierEstimates[tier] else { continue }
            let most = availableCents / Money.centsFromUsd(band.lowUsd)
            if most < 1 { continue }
            let fewest = availableCents / Money.centsFromUsd(band.highUsd)
            if fewest < 1 {
                phrases.append("up to \(most) \(tier.rawValue) \(most == 1 ? "run" : "runs")")
            } else {
                phrases.append("\(fewest)–\(most) \(tier.rawValue) runs")
            }
        }
        if phrases.isEmpty { return CreditsText.notEnoughForARun }
        return "≈ " + phrases.joined(separator: ", or ")
    }
}

// MARK: - Top-up options, with the accent budget made structural

public enum TopUpEmphasis: String, Codable, Sendable { case primary, ghost }

public struct TopUpOption: Codable, Sendable, Equatable {
    public let cents: Cents
    /// `+ $25`, compact — the mock drops a zero fraction on a whole amount.
    public let label: String
    public let emphasis: TopUpEmphasis

    public init(cents: Cents, label: String, emphasis: TopUpEmphasis) {
        self.cents = cents
        self.label = label
        self.emphasis = emphasis
    }
}

public extension Credits {
    /// The mock's three amounts, in its order, with its emphasis.
    ///
    /// DESIGN.md's accent budget allows **one proof-red filled moment per
    /// viewport** and this screen spends it on `+ $100`. `spendsExactlyOneFill`
    /// is the check a test drives; a list of three primary buttons is the single
    /// easiest way to break the rule and it would pass every other check here.
    static let topUpOptions: [TopUpOption] = [
        TopUpOption(cents: 2_500, label: "+ $25", emphasis: .ghost),
        TopUpOption(cents: 5_000, label: "+ $50", emphasis: .ghost),
        TopUpOption(cents: 10_000, label: "+ $100", emphasis: .primary),
    ]

    static func spendsExactlyOneFill(_ options: [TopUpOption]) -> Bool {
        options.filter { $0.emphasis == .primary }.count == 1
    }

    static func isTopUpAmount(_ cents: Cents) -> Bool {
        topUpOptions.contains { $0.cents == cents }
    }
}

// MARK: - Plans, disclosed on both surfaces

public struct PlanPrice: Codable, Sendable, Equatable {
    public enum Surface: String, Codable, Sendable { case web, appStore = "app-store" }

    public let surface: Surface
    public let label: String
    public let price: String

    public init(surface: Surface, label: String, price: String) {
        self.surface = surface
        self.label = label
        self.price = price
    }
}

public extension Credits {
    /// APPS-00: the App Store price carries +15% to absorb Apple's cut.
    static let webPlanMonthlyCents: Cents = 1_200
    static let appStorePlanMonthlyCents: Cents = 1_380

    /// Both prices, always, on both surfaces. APPS-00 requires the App Store's
    /// higher price to be disclosed on the web rather than hidden from web
    /// buyers, and the mock draws both rows on the Mac.
    static let planPrices: [PlanPrice] = [
        PlanPrice(surface: .web, label: "Web", price: "\(Money.format(webPlanMonthlyCents, .compact)) / mo"),
        PlanPrice(
            surface: .appStore,
            label: "App Store",
            price: "\(Money.format(appStorePlanMonthlyCents, .exact)) / mo"
        ),
    ]
}

// MARK: - The view: an enum, so an unexplained gate cannot be rendered

/// What the Credits surface shows.
///
/// The `notSubscribed` case has **no balance, no top-up list and no `disabled`
/// flag**, and its reason is a non-optional `String`. There is therefore no
/// value of this type that renders a dead control, and none that renders a gate
/// with nothing to read.
///
/// The macOS mock draws both cards side by side because a mock's job is to show
/// every state at once. The product shows one: a `$0.00` balance offered to
/// somebody who cannot have one is the disabled control in a different hat.
public enum CreditsView: Codable, Sendable, Equatable {
    case entitled(Entitled)
    case notSubscribed(NotSubscribed)

    public struct Entitled: Sendable, Equatable {
        public let balance: CreditBalance
        /// `$24.80`, exact — a balance is a fact.
        public let balanceText: String
        /// `≈ 8–24 fast runs, or 3–8 max runs` — a band, because it is a forecast.
        public let runsEstimate: String
        public let topUps: [TopUpOption]
        public let spendRule: String
        public let termsNote: String

        public init(
            balance: CreditBalance,
            balanceText: String,
            runsEstimate: String,
            topUps: [TopUpOption],
            spendRule: String,
            termsNote: String
        ) {
            self.balance = balance
            self.balanceText = balanceText
            self.runsEstimate = runsEstimate
            self.topUps = topUps
            self.spendRule = spendRule
            self.termsNote = termsNote
        }
    }

    public struct NotSubscribed: Sendable, Equatable {
        /// Never blank. This is the whole of "stated, not disabled".
        public let reason: String
        public let plans: [PlanPrice]
        public let appleNote: String
        public let action: String

        public init(reason: String, plans: [PlanPrice], appleNote: String, action: String) {
            self.reason = reason
            self.plans = plans
            self.appleNote = appleNote
            self.action = action
        }
    }

    /// Build the view from the entitlement and the position.
    ///
    /// `unavailableReason` being nil is the case this exists for: the wire
    /// allows it, and a nil rendered into the card is the unexplained gate. The
    /// fallback is applied here, once, rather than in each of three clients.
    public static func of(
        entitled: Bool,
        unavailableReason: String?,
        ledger: CreditLedger
    ) -> CreditsView {
        if !entitled {
            let trimmed = unavailableReason?.trimmingCharacters(in: .whitespacesAndNewlines)
            return .notSubscribed(
                NotSubscribed(
                    reason: (trimmed?.isEmpty == false ? trimmed! : CreditsText.gateReason),
                    plans: Credits.planPrices,
                    appleNote: CreditsText.appleCutNote,
                    action: CreditsText.seePlans
                )
            )
        }

        let balance = CreditBalance.of(ledger)
        return .entitled(
            Entitled(
                balance: balance,
                balanceText: Money.format(balance.availableCents, .exact),
                runsEstimate: Credits.runsEstimate(balance.availableCents),
                topUps: Credits.topUpOptions,
                spendRule: CreditsText.spendRule,
                termsNote: CreditsText.termsNote
            )
        )
    }

    private enum CodingKeys: String, CodingKey {
        case access, balance, balanceText, runsEstimate, topUps, spendRule, termsNote
        case reason, plans, appleNote, action
    }

    private enum Access: String, Codable { case entitled, notSubscribed = "not-subscribed" }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(Access.self, forKey: .access) {
        case .entitled:
            self = .entitled(
                Entitled(
                    balance: try container.decode(CreditBalance.self, forKey: .balance),
                    balanceText: try container.decode(String.self, forKey: .balanceText),
                    runsEstimate: try container.decode(String.self, forKey: .runsEstimate),
                    topUps: try container.decode([TopUpOption].self, forKey: .topUps),
                    spendRule: try container.decode(String.self, forKey: .spendRule),
                    termsNote: try container.decode(String.self, forKey: .termsNote)
                )
            )
        case .notSubscribed:
            self = .notSubscribed(
                NotSubscribed(
                    reason: try container.decode(String.self, forKey: .reason),
                    plans: try container.decode([PlanPrice].self, forKey: .plans),
                    appleNote: try container.decode(String.self, forKey: .appleNote),
                    action: try container.decode(String.self, forKey: .action)
                )
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .entitled(view):
            try container.encode(Access.entitled, forKey: .access)
            try container.encode(view.balance, forKey: .balance)
            try container.encode(view.balanceText, forKey: .balanceText)
            try container.encode(view.runsEstimate, forKey: .runsEstimate)
            try container.encode(view.topUps, forKey: .topUps)
            try container.encode(view.spendRule, forKey: .spendRule)
            try container.encode(view.termsNote, forKey: .termsNote)
        case let .notSubscribed(view):
            try container.encode(Access.notSubscribed, forKey: .access)
            try container.encode(view.reason, forKey: .reason)
            try container.encode(view.plans, forKey: .plans)
            try container.encode(view.appleNote, forKey: .appleNote)
            try container.encode(view.action, forKey: .action)
        }
    }
}

/// The wire response the clients read.
public struct CreditsResponse: Codable, Sendable {
    public let view: CreditsView
    public let now: Int

    public init(view: CreditsView, now: Int) {
        self.view = view
        self.now = now
    }
}

// MARK: - Routing: which money pays, per provider

public enum FundingSource: String, Codable, Sendable { case key, credits }

/// Where a run executes. The mirror of `runExecutionSchema`.
///
/// Defaults to `local` everywhere it appears, matching the contract: a caller
/// that does not say is assumed to be spending its own keys on its own machine,
/// which is the safe direction — it never silently spends ours.
public enum RunExecution: String, Codable, Sendable, CaseIterable {
    case local, cloud
}

public enum Funding {
    /// Can the thing that will execute this run actually reach this key?
    ///
    /// Mirrors `isKeyReachable`. For a **local** run every state is reachable —
    /// the run executes on the user's own Mac, which holds its own key whether
    /// or not the cloud was ever told about it. For a **cloud** run only
    /// `heldInCloud` is: `heldLocally` is in a Keychain the sandbox is not, and
    /// `synced` is sealed with a passphrase the server does not have.
    public static func isReachable(_ keyState: KeyStorageState, from execution: RunExecution) -> Bool {
        guard execution == .cloud else { return true }
        return keyState == .heldInCloud
    }

    /// A cloud run naming a key that exists and cannot be reached from the
    /// cloud. Mirrors `isKeyStranded`.
    ///
    /// Refused rather than routed to credits: the user HAS a key and reasonably
    /// believes it is what pays, and spending ours instead overrides a decision
    /// they made — the same override a breached budget already refuses.
    public static func isStranded(_ keyState: KeyStorageState, from execution: RunExecution) -> Bool {
        execution == .cloud && keyState != .absent && !isReachable(keyState, from: execution)
    }

    /// "Credits are spent only when no key of the user's covers the run", read
    /// literally — and with the second half of the sentence, which is that
    /// credits only exist where we front the spend.
    ///
    /// **Three conditions, and `execution` is the one this mirror was missing.**
    ///
    /// - The run executes in the **cloud**. On the user's own Mac their own keys
    ///   run the job whether or not the cloud was ever told about them
    ///   (`keyState` is what it was *told*, not what exists).
    /// - **No key is held.** A key exists → the key pays, under its own budget,
    ///   and a breached budget refuses. **Credits never pay around a ceiling the
    ///   user set.**
    /// - The account is **entitled**.
    ///
    /// This function took no `execution` until `DOS-key-vault` and answered
    /// `.credits` for an absent key on a **local** run by an entitled account —
    /// our money, for a job running on somebody's laptop, which is exactly what
    /// the TypeScript parameter's own doc comment says it exists to prevent. No
    /// fixture row combined local, absent and entitled, so `credits.fixtures.json`
    /// agreed with both sides while the two disagreed with each other. There is
    /// now a row for it.
    ///
    /// So `key` means "the user's own provider account pays" and `credits`
    /// means "ours does". It is about whose money moves, not about which record
    /// the cloud happens to hold.
    public static func source(
        for keyState: KeyStorageState,
        execution: RunExecution,
        entitled: Bool
    ) -> FundingSource {
        execution == .cloud && keyState == .absent && entitled ? .credits : .key
    }

    /// The sentence a shortfall renders, in the same register as the budget's
    /// own refusal. The committed figure is named rather than folded into the
    /// remainder: "you have $2.40" and "you have $2.40 because $4.60 is
    /// committed to the run you started ninety seconds ago" are different facts,
    /// and only the second is actionable.
    public static func refusalMessage(
        estimateLowCents: Cents,
        estimateHighCents: Cents,
        availableCents: Cents,
        committedCents: Cents
    ) -> String {
        let high = Money.format(estimateHighCents, .compact).replacingOccurrences(of: "$", with: "")
        let band = "Estimated \(Money.format(estimateLowCents, .compact))–\(high)"
        let committed = committedCents > 0
            ? " and \(Money.format(committedCents, .exact)) is already committed to runs in flight"
            : ""
        return "\(band); \(Money.format(availableCents, .exact)) of your credit balance is available"
            + "\(committed). Nothing has been charged."
    }
}
