import Foundation

/// A runner offered as a way forward after a refusal.
///
/// Unavailable ones are listed last and marked, never dropped — the same rule
/// `DispatchGuard` follows for machines, and for the same reason: omitting one
/// leaves a user wondering whether it was forgotten or simply not offered.
public struct RunnerAlternative: Equatable, Sendable, Identifiable {
    public let id: RunnerID
    public let name: String
    public let detail: String
    public let available: Bool

    public init(id: RunnerID, name: String, detail: String, available: Bool) {
        self.id = id
        self.name = name
        self.detail = detail
        self.available = available
    }
}

public struct RunnerRefusal: Equatable, Sendable {
    public let runner: RunnerID
    public let runnerLabel: String
    /// What the picker showed when the person chose.
    public let stateAtSelection: RunnerState
    /// What it is now, which is why this is a refusal.
    public let stateNow: RunnerState
    /// A stated sentence, never a bare code.
    public let message: String
    /// Always false. Nothing started, so nothing was charged.
    public let charged: Bool
    public let alternatives: [RunnerAlternative]
    public let attemptedAt: Date
}

public enum RunnerDecision: Equatable, Sendable {
    /// The execution is only reachable through here, so nothing can spend without
    /// having passed the re-check.
    case accepted(runner: RunnerID, execution: RunnerExecution)
    case refused(RunnerRefusal)

    public var isAccepted: Bool {
        if case .accepted = self { return true }
        return false
    }
}

/// The last check before anything spends.
///
/// CP §6.14: *"Re-check entity state at process time, not enqueue time."* The
/// picker's list is a snapshot; between a person reading it and the job starting,
/// a CLI can be signed out, uninstalled, or upgraded into a build that no longer
/// identifies itself. The brief's fourth acceptance criterion is exactly that
/// window.
public enum RunnerGuard {
    public static func decide(
        chosen: RunnerID,
        selectedWhen selection: [RunnerStatus],
        reprobe: () -> [RunnerStatus],
        job: RunnerJob,
        ambientEnvironment: [String: String] = ProcessInfo.processInfo.environment,
        now: Date = Date()
    ) -> RunnerDecision {
        let fresh = reprobe()
        let descriptor = RunnerCatalogue.descriptor(for: chosen)
        let atSelection = selection.first { $0.id == chosen }?.state ?? .absent

        guard let current = fresh.first(where: { $0.id == chosen }) else {
            return .refused(RunnerRefusal(
                runner: chosen,
                runnerLabel: descriptor.label,
                stateAtSelection: atSelection,
                stateNow: .absent,
                message: "\(descriptor.label) is no longer on this Mac. Nothing has started and "
                    + "nothing has been charged.",
                charged: false,
                alternatives: alternatives(from: fresh, excluding: chosen),
                attemptedAt: now
            ))
        }

        do {
            let execution = try descriptor.execution(
                for: job, status: current, ambientEnvironment: ambientEnvironment
            )
            return .accepted(runner: chosen, execution: execution)
        } catch {
            return .refused(RunnerRefusal(
                runner: chosen,
                runnerLabel: descriptor.label,
                stateAtSelection: atSelection,
                stateNow: current.state,
                message: message(for: current, wasAvailable: atSelection == .ready),
                charged: false,
                alternatives: alternatives(from: fresh, excluding: chosen),
                attemptedAt: now
            ))
        }
    }

    private static func message(for status: RunnerStatus, wasAvailable: Bool) -> String {
        let label = status.descriptor.label
        let lead = wasAvailable
            ? "\(label) stopped being usable between choosing it and starting."
            : "\(label) cannot run this."
        return "\(lead) \(status.detail). Nothing has started and nothing has been charged."
    }

    private static func alternatives(
        from statuses: [RunnerStatus],
        excluding excluded: RunnerID
    ) -> [RunnerAlternative] {
        let others = statuses.filter { $0.id != excluded }
        let usable = others.filter(\.isSelectable)
        let rest = others.filter { !$0.isSelectable }
        return (usable + rest).map {
            RunnerAlternative(
                id: $0.id,
                name: "\($0.descriptor.label) · \($0.descriptor.modelLine)",
                detail: $0.detail,
                available: $0.isSelectable
            )
        }
    }
}
