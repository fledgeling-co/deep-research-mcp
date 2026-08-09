import Foundation
import AppCore
import DossierKit
import DossierRunners

/// What a dispatch is about to cost, and whether it may.
///
/// One member, resolved at the moment of the dispatch rather than at the moment
/// of the choice. A run parked behind a rate limit for an hour is chosen with one
/// picture of the budget and started with another, which is the same argument
/// `RunnerGuard` is re-probed for.
public struct SpendRequest: Equatable, Sendable {
    public let runId: String
    public let memberId: String
    /// The runner that will actually execute — `RunnerGuard`'s answer, not the
    /// composer's request. Charging for an engine that is not the one running is
    /// how the number a person agreed to and the number on the ledger diverge.
    public let runner: RunnerID
    public let tier: RunTier

    public init(runId: String, memberId: String, runner: RunnerID, tier: RunTier) {
        self.runId = runId
        self.memberId = memberId
        self.runner = runner
        self.tier = tier
    }
}

/// The answer. **A refusal is a value, never an exception.**
///
/// `SpendRefusal` is `DossierKit`'s own type, unchanged: it already carries the
/// provider, both ends of the band, the remainder, the limit and the reset label,
/// and its `message` is the sentence the mock's refusal card renders. Nothing
/// here reconstructs a sentence from a code, and nothing throws — a thrown
/// refusal is one that cannot be rendered, and this one has to be.
public enum SpendAuthorisation: Equatable, Sendable {
    /// Reserve this much before spawning. Zero is a normal answer, not a skip.
    case allowed(cents: Cents)
    case refused(SpendRefusal)
}

/// Asked before every spawn. Injected, so a dispatcher test needs no money.
public protocol SpendAuthorising: Sendable {
    func authorise(_ request: SpendRequest) -> SpendAuthorisation
}

/// The default for a machine with no budgets configured, and for every existing
/// test that has no opinion about money.
///
/// It still computes the band rather than answering zero: *what a run costs* and
/// *whether a ceiling refuses it* are different questions, and only the second
/// needs a budget. A Mac with no budget set still records what it spent.
public struct UnbudgetedSpendAuthority: SpendAuthorising {
    public init() {}

    public func authorise(_ request: SpendRequest) -> SpendAuthorisation {
        .allowed(cents: ResearchEstimate.cents(
            tier: request.tier,
            billing: RunnerCatalogue.descriptor(for: request.runner).billing
        ).high)
    }
}

/// The real one: the band from `ResearchEstimate`, the verdict from `BudgetGuard`.
///
/// ## It re-implements neither half
///
/// The band is `ResearchEstimate.cents` — **the same pure function
/// `ComposerModel.estimate` calls to draw the "Before you spend" card**, over
/// `DossierKit.Credits.tierEstimates`. One implementation and two callers is what
/// makes it impossible for the band a person agreed to and the band that reaches
/// the ledger to disagree; two implementations is how they come to.
///
/// The verdict is `BudgetGuard.decide`, which is pinned to
/// `packages/contract`'s TypeScript by a shared fixture table. The Mac is the
/// keyholder and can refuse with no server involved, and it must reach the same
/// verdict `apps/api` would — two implementations of a spending limit that
/// disagree is not an inconsistency, it is a way to spend money the user said not
/// to spend.
///
/// ## Standings are supplied, never computed here
///
/// The same discipline `RunHost` already applies to budgets: this type forms no
/// opinion about what a ceiling is or what has been spent, which is guaranteed by
/// there being no code here that could. It asks for the standings and asks the
/// guard.
public struct BudgetSpendAuthority: SpendAuthorising {
    private let standings: @Sendable () -> [ProviderStanding]

    public init(standings: @escaping @Sendable () -> [ProviderStanding]) {
        self.standings = standings
    }

    public func authorise(_ request: SpendRequest) -> SpendAuthorisation {
        let descriptor = RunnerCatalogue.descriptor(for: request.runner)
        let band = ResearchEstimate.cents(tier: request.tier, billing: descriptor.billing)

        // No provider key means no per-key ceiling that could refuse this. A
        // signed-in CLI spends a subscription; an `.unconfirmed` one spends
        // something we cannot name, and naming a budget for it would be a guess
        // about whose money moved. It still commits its band — the figure
        // reaches the ledger even where no ceiling governs it.
        guard let provider = RunnerFunding.provider(for: request.runner) else {
            return .allowed(cents: band.high)
        }

        // `BudgetGuard` takes the band in dollars and does its own rounding,
        // away from zero, so a fractional cent rounds towards refusing. Passing
        // pre-rounded cents back through would round twice.
        let decision = BudgetGuard.decide(
            standings: standings(),
            estimateLowUsd: usd(band.low),
            estimateHighUsd: usd(band.high),
            requested: [provider]
        )

        switch decision {
        case let .refused(refusals, _):
            // One provider was requested, so there is one refusal; `first` rather
            // than a subscript because an empty list would be a crash on a path
            // whose whole job is to avoid an unrecoverable outcome.
            guard let refusal = refusals.first else { return .allowed(cents: band.high) }
            return .refused(refusal)

        case let .allowed(commitments):
            // The guard's own figure, not ours: it is the one that was checked
            // against the remainder, and a second arithmetic path here could
            // reserve an amount nothing verified.
            return .allowed(cents: commitments.first(where: { $0.provider == provider })?.cents
                ?? band.high)
        }
    }

    private func usd(_ cents: Cents) -> Double { Double(cents) / 100 }
}
