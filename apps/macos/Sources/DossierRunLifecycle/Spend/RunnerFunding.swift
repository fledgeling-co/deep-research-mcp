import Foundation
import AppCore
import DossierKit
import DossierRunners

/// Which provider key a runner actually spends, when it spends one at all.
///
/// This mapping did not exist anywhere in the repo, and its absence had already
/// produced a defect: `ComposerModel.budgetRemaining` guessed it by
/// substring-matching a runner's label against a budget's provider name, and for
/// the one `.metered` runner the guess fails in both directions —
/// `"vercel ai sdk"` does not contain `"vercel ai gateway"` and the reverse is
/// equally false. The composer's "budget left" row was therefore silently omitted
/// for the only runner it exists to serve.
///
/// ## Why a switch, and why here
///
/// **Total on purpose.** A runner added to `RunnerCatalogue` later stops this
/// compiling rather than quietly drawing on no budget — the same guard
/// `IntentRouter` puts on `Intent.Kind`, for the same reason: the failure of a
/// non-total switch here is a key that spends against no ceiling.
///
/// It lives in `DossierRunLifecycle` because that is the only module that imports
/// both `DossierRunners` (for `RunnerID`) and `DossierKit` (for `ProviderId`).
/// `DossierRunners` imports neither, and giving `RunnerDescriptor` a provider
/// field would mean adding a module dependency to the package graph to carry one
/// optional enum.
///
/// ## `nil` is the common answer and it is not a gap
///
/// A signed-in CLI spends a subscription the user already pays for; there is no
/// provider key, so there is no per-key ceiling that could refuse it. An
/// `.unconfirmed` runner spends something we cannot name — which is exactly why
/// `ResearchEstimate` gives it the tier band rather than `$0`, erring against the
/// wallet. Both still commit their band; they simply cannot be *refused* by a
/// budget, because naming a budget for them would be inventing which pocket the
/// money came from.
public enum RunnerFunding {

    /// The provider whose key this runner draws on, or nil when it draws on none.
    public static func provider(for runner: RunnerID) -> ProviderId? {
        switch runner {
        case .vercelAISDK:
            // The AI Gateway token, `vck_`. The only runner in the catalogue
            // billed per token against a key the user holds.
            return .vercel
        case .claudeOpus, .claudeSonnet, .cursor:
            // Confirmed subscriptions. `billingNote` says so and
            // `BillingModel.beatsMeteredBalance` ranks them for it.
            return nil
        case .codex, .eve:
            // `.unconfirmed`. Coverage "is not stated on the CLI page", so no
            // provider is claimed — a claimed one would be a guess about whose
            // money moved, printed on a budget card as if it were measured.
            return nil
        }
    }
}
