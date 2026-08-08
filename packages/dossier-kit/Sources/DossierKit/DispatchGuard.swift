import Foundation

/// The dispatch guard.
///
/// CP §6.14: re-check entity state at process time, not enqueue time. The fleet
/// list is a snapshot; between the user reading it and the job being accepted
/// the machine may have slept. The brief's fourth acceptance criterion is
/// exactly that window, and it requires the refusal to state a reason AND offer
/// the reachable alternatives — "the alternatives are rows you can act on, not
/// a sentence telling you to go and look" (mock caption).
public enum DispatchGuard {
    /// `cloud` is a literal target id; anything else is a device id.
    public static let cloudTargetId = "cloud"
}

public struct DispatchAlternative: Sendable, Equatable, Identifiable {
    public enum Kind: String, Sendable, Equatable { case device, cloud }

    public let kind: Kind
    public let id: String
    public let name: String
    /// False for a listed-but-unreachable machine, which is still shown.
    public let available: Bool
    public let detail: String
}

public enum DispatchRefusalReason: String, Sendable, Equatable {
    /// The target was reachable when listed and is not now — the criterion's case.
    case targetUnreachable
    /// The target id names nothing in this fleet.
    case targetUnknown
    /// A phone, an iPad or a browser tab cannot execute a run.
    case targetCannotAcceptWork
    /// Cloud was chosen without an entitlement.
    case cloudUnavailable
}

public struct DispatchRefusal: Sendable, Equatable {
    public let reason: DispatchRefusalReason
    public let targetId: String
    /// Present when the target is a known device.
    public let targetName: String?
    public let lastHeartbeatAt: Date?
    public let attemptedAt: Date
    /// Always false. Nothing has started, so nothing has been charged.
    public let charged: Bool
    /// A stated sentence, never a bare code.
    public let message: String
    public let alternatives: [DispatchAlternative]
}

public enum DispatchDecision: Sendable, Equatable {
    case accepted(targetId: String, targetName: String)
    case refused(DispatchRefusal)
}

public func decideDispatch(
    targetId: String,
    devices: [Device],
    cloud: CloudEntry,
    now: Date,
    density: RowDensity = .full
) -> DispatchDecision {
    func alternatives(excluding excludedId: String?) -> [DispatchAlternative] {
        let candidates = devices.filter { $0.id != excludedId && $0.kind.capabilities.acceptsWork }
        // Most recently heard from first: the machine that answered three
        // seconds ago is the one most likely to still be there on the retry.
        let byRecency: (Device, Device) -> Bool = {
            ($0.lastSeenAt ?? .distantPast) > ($1.lastSeenAt ?? .distantPast)
        }
        let reachable = candidates
            .filter { isReachable(lastSeenAt: $0.lastSeenAt, now: now) }
            .sorted(by: byRecency)
        let unreachable = candidates
            .filter { !isReachable(lastSeenAt: $0.lastSeenAt, now: now) }
            .sorted(by: byRecency)

        var out = reachable.map {
            DispatchAlternative(kind: .device, id: $0.id, name: $0.name, available: true,
                                detail: $0.detail(at: now, density: density))
        }

        out.append(
            DispatchAlternative(
                kind: .cloud, id: DispatchGuard.cloudTargetId, name: "Cloud",
                available: cloud.available,
                detail: cloud.available
                    ? "subscription · always on · \(cloud.costBand.formatted) for this run"
                    : (cloud.unavailableReason ?? "no subscription")
            )
        )

        // Unreachable machines are listed last and marked, never dropped:
        // omitting one "would leave a user wondering whether the Mac mini had
        // been forgotten or was simply not offered".
        out.append(contentsOf: unreachable.map {
            DispatchAlternative(kind: .device, id: $0.id, name: $0.name, available: false,
                                detail: $0.detail(at: now, density: density))
        })

        return out
    }

    if targetId == DispatchGuard.cloudTargetId {
        if cloud.available { return .accepted(targetId: targetId, targetName: "Cloud") }
        return .refused(DispatchRefusal(
            reason: .cloudUnavailable, targetId: targetId, targetName: "Cloud",
            lastHeartbeatAt: nil, attemptedAt: now, charged: false,
            message: cloud.unavailableReason ?? "Cloud runs need a subscription.",
            alternatives: alternatives(excluding: nil)
        ))
    }

    guard let target = devices.first(where: { $0.id == targetId }) else {
        return .refused(DispatchRefusal(
            reason: .targetUnknown, targetId: targetId, targetName: nil,
            lastHeartbeatAt: nil, attemptedAt: now, charged: false,
            message: "That machine is no longer in your fleet. Nothing has started.",
            alternatives: alternatives(excluding: targetId)
        ))
    }

    guard target.kind.capabilities.acceptsWork else {
        return .refused(DispatchRefusal(
            reason: .targetCannotAcceptWork, targetId: targetId, targetName: target.name,
            lastHeartbeatAt: target.lastSeenAt, attemptedAt: now, charged: false,
            message: "\(target.name) dispatches runs, it does not execute them.",
            alternatives: alternatives(excluding: targetId)
        ))
    }

    guard isReachable(lastSeenAt: target.lastSeenAt, now: now) else {
        return .refused(DispatchRefusal(
            reason: .targetUnreachable, targetId: targetId, targetName: target.name,
            lastHeartbeatAt: target.lastSeenAt, attemptedAt: now, charged: false,
            message: "\(target.name) stopped answering before the job was accepted. Nothing has started and nothing has been charged.",
            alternatives: alternatives(excluding: targetId)
        ))
    }

    return .accepted(targetId: targetId, targetName: target.name)
}
