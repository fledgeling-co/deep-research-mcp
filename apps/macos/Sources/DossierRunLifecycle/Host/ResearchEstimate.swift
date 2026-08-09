import Foundation
import AppCore
import DossierKit
import DossierRunners

/// What a run will cost, before it costs it.
///
/// The composer's "Before you spend" card and the host's `StartRequest` both come
/// through here, and that is the whole point of the type existing. Two
/// implementations of one band is how the number a person agreed to and the
/// number that reaches the ledger come to disagree for the same run — and by the
/// time anyone notices, the money has moved.
///
/// ## Where the numbers come from
///
/// `DossierKit.Credits.tierEstimates` — not restated here. Its own doc comment
/// already says these are *"the same two bands the composer's 'Before you spend'
/// card shows"*, and `packages/contract`'s `TIER_ESTIMATES` carries the identical
/// table with a test named *"derives the band from the same tier estimates the
/// composer shows"*. This is that composer. It reads the table.
///
/// ## Why the tier is not the whole answer
///
/// The Mac's picker chooses **which engine executes**, and that decides whether
/// anything is metered at all. `RunnerDescriptor.billing` already knows:
///
/// | `billing` | Band | Why |
/// |---|---|---|
/// | `.subscription` | `$0` | Nothing is metered. The first-run screen's own promise is *"You can start without an API key — Dossier will use a coding CLI you already pay for."* Quoting `~$1–3` beside that would contradict the product's central claim and overstate a cost by its entire value. |
/// | `.metered` | the tier band | Billed per token against the person's own key. |
/// | `.unconfirmed` | the tier band | `RunnerCatalogue` says coverage *"is not stated on the CLI page. Treat coverage as unconfirmed."* `$0` would be a promise nobody verified. Showing the band errs against the wallet rather than for it, which is the direction `BillingModel` already documents for the routing tie-break. |
///
/// There is no function here that returns a single figure. `CostBand` has no
/// exact-value initialiser and `cents` returns a pair.
public enum ResearchEstimate {
    /// The band to show, and to commit.
    public static func band(tier: RunTier, billing: BillingModel) -> AppCore.CostBand {
        // A confirmed subscription is the one case where `$0` is a fact rather
        // than a hope, and `beatsMeteredBalance` is the existing expression of
        // exactly that distinction — `.unconfirmed` is deliberately not ranked
        // as a subscription there, and must not be here either.
        guard !billing.beatsMeteredBalance else { return .free }

        // `Credits.tierEstimates` is a dictionary and a missing key would be a
        // programming error, not a state. Falling back to the cheaper band would
        // understate a cost silently; falling back to `max` overstates it, which
        // is the safe direction, and `ResearchEstimateTests` asserts both keys
        // are present so the fallback is unreachable.
        let estimate = Credits.tierEstimates[tier] ?? (lowUsd: 3, highUsd: 7)
        return .estimate(
            low: Decimal(estimate.lowUsd),
            high: Decimal(estimate.highUsd)
        )
    }

    /// The same band as integer cents, which is what the journal records.
    ///
    /// `Money.centsFromUsd` rounds **away from zero** — its own comment says the
    /// direction is chosen so a fractional cent rounds towards refusing rather
    /// than towards spending. Converting here rather than at the call site is
    /// what keeps that one decision in one place.
    public static func cents(tier: RunTier, billing: BillingModel) -> (low: Cents, high: Cents) {
        switch band(tier: tier, billing: billing) {
        case .free:
            return (0, 0)
        case let .range(low, high):
            return (
                Money.centsFromUsd((low as NSDecimalNumber).doubleValue),
                Money.centsFromUsd((high as NSDecimalNumber).doubleValue)
            )
        }
    }

    /// Why the band reads as it does, in the runner's own words.
    ///
    /// Rendered verbatim beneath the number so the *reason* travels with it. It is
    /// `billingNote` rather than a sentence written here, because the catalogue's
    /// notes are dated and sourced and a paraphrase would drop the date.
    public static func note(for descriptor: RunnerDescriptor) -> String {
        descriptor.billingNote
    }

    /// The mock's own line under the card, verbatim.
    ///
    /// It says two things and both are load-bearing: the number is a band, and
    /// the charge does not depend on whether anybody reads the result.
    public static let bandDisclaimer =
        "A band, not a quote. You are charged whether or not you read the result."
}
