import Foundation
import AppCore

/// Why a runner was not chosen. Rejections are returned, not discarded: the picker
/// has to state a reason for every row it disables, and a router that returns only
/// a winner cannot supply one.
public struct RunnerRejection: Equatable, Sendable, Identifiable {
    public let id: RunnerID
    public let why: String

    public init(id: RunnerID, why: String) {
        self.id = id
        self.why = why
    }
}

/// The routing decision, with its reasoning attached.
public struct RunnerChoice: Equatable, Sendable {
    /// Nil when nothing can run the job — the mock's "No runner available" screen.
    public let chosen: RunnerStatus?
    public let reason: String
    /// The one that would run if the chosen runner turned out to be unusable at
    /// spawn. Named for the same purpose the engine names its own: so a refusal can
    /// say what to reach for.
    public let runnerUp: RunnerStatus?
    public let rejected: [RunnerRejection]

    public var canRun: Bool { chosen != nil }
}

/// Routing.
///
/// The order is the engine's, quoted from `packages/mcp/src/providers/registry.ts`:
/// *"The documented tie-break order is capability, then billing, then cost, then
/// dated accuracy as weak evidence, then diversity."*
///
/// This feature implements the first three. The last two need per-run evidence
/// that only `DOS-run-lifecycle` will have, and inventing a proxy for them here
/// would be worse than leaving them out.
public enum RunnerRouter {
    public static func choose(among statuses: [RunnerStatus], for job: RunnerJob) -> RunnerChoice {
        // 1. CAPABILITY. Nothing that is not `ready` is eligible, and an ambiguous
        //    binary is excluded here rather than ranked and hopefully not picked.
        var rejected: [RunnerRejection] = []
        var eligible: [RunnerStatus] = []
        for status in statuses {
            if status.isSelectable {
                eligible.append(status)
            } else {
                rejected.append(RunnerRejection(id: status.id, why: status.detail))
            }
        }

        guard !eligible.isEmpty else {
            return RunnerChoice(
                chosen: nil,
                reason: "Nothing on this Mac can run this job.",
                runnerUp: nil,
                rejected: rejected
            )
        }

        // Catalogue order is the stable final tie-break, exactly as the engine uses
        // the order a provider was offered in. Without it the winner among equals
        // is a property of `sort` rather than of a decision anyone made.
        let order = Dictionary(
            uniqueKeysWithValues: RunnerCatalogue.all.enumerated().map { ($0.element.id, $0.offset) }
        )

        let ranked = eligible.sorted { left, right in
            // 2. BILLING. A subscription already paid for beats a metered balance.
            //    An UNCONFIRMED claim does not count as a subscription: treating an
            //    unverified claim as confirmed spends the wrong pocket.
            let leftSubscribed = left.descriptor.billing.beatsMeteredBalance
            let rightSubscribed = right.descriptor.billing.beatsMeteredBalance
            if leftSubscribed != rightSubscribed { return leftSubscribed }

            // 3. COST, on the worst case of the band.
            let leftCost = ceiling(of: marginalCost(of: left.descriptor, for: job))
            let rightCost = ceiling(of: marginalCost(of: right.descriptor, for: job))
            if leftCost != rightCost { return leftCost < rightCost }

            return (order[left.id] ?? .max) < (order[right.id] ?? .max)
        }

        let chosen = ranked[0]
        let runnerUp = ranked.dropFirst().first
        for status in ranked.dropFirst() {
            rejected.append(RunnerRejection(
                id: status.id,
                why: "eligible, but \(chosen.descriptor.label) ranks ahead of it"
            ))
        }

        return RunnerChoice(
            chosen: chosen,
            reason: describe(chosen, job: job, eligibleCount: eligible.count),
            runnerUp: runnerUp,
            rejected: rejected
        )
    }

    /// What this runner adds to the bill for this job.
    ///
    /// A CLI is `.free` in dollars, and that is a real statement rather than a
    /// rounding: the price it does carry is subscription quota, which — as the
    /// engine puts it — is the one price in this system Dossier cannot see, meter
    /// or put a ceiling on. Not being able to meter it is not the same as it being
    /// zero, and the choice text says so.
    public static func marginalCost(of descriptor: RunnerDescriptor, for job: RunnerJob) -> CostBand {
        descriptor.kind == .hostedSDK ? job.meteredEstimate : .free
    }

    private static func ceiling(of band: CostBand) -> Decimal {
        switch band {
        case .free: return 0
        case let .range(_, high): return high
        }
    }

    private static func describe(
        _ status: RunnerStatus,
        job: RunnerJob,
        eligibleCount: Int
    ) -> String {
        let others = eligibleCount - 1
        let alsoCould = others > 0 ? " \(others) other\(others == 1 ? "" : "s") could have." : ""
        switch status.descriptor.billing {
        case .subscription:
            return "\(status.descriptor.label) runs on a subscription you already pay for, so this "
                + "job adds nothing to a metered balance — though it does spend subscription quota "
                + "Dossier cannot meter.\(alsoCould)"
        case .unconfirmed:
            return "\(status.descriptor.label) is the highest-ranked runner available. Whether its "
                + "subscription covers this is not confirmable, so it is not counted as one.\(alsoCould)"
        case .metered:
            let band = marginalCost(of: status.descriptor, for: job).formatted
            return "No signed-in CLI is available, so this runs on your own key at an estimated "
                + "\(band). A band, not a quote.\(alsoCould)"
        }
    }
}
