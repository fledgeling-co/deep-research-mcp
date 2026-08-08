import Foundation

/// The pairing and reachability policy — the rules both transports enforce.
///
/// Constants come from `design/mocks/html/dossier-pairing-mock.html`, which is
/// authoritative on behaviour, and match `packages/contract/src/policy.ts`
/// value for value.
public enum PairingPolicy {
    public static let codeTTL: TimeInterval = 5 * 60
    public static let maxRedeemAttempts = 5
    public static let redeemLockout: TimeInterval = 15 * 60

    /// The same cap counted per network address rather than per device.
    ///
    /// An installation id is chosen by the client, so an attacker who rotates
    /// it would otherwise get unbounded attempts. It is five devices' worth
    /// rather than five, because a household shares one address and one
    /// person's mistyping must not pause everyone else's phone.
    public static let maxRedeemAttemptsPerAddress = maxRedeemAttempts * 5

    /// A device that can accept work beats every 15s and is reachable for 45s.
    public static let heartbeatInterval: TimeInterval = 15
    public static let reachableWindow: TimeInterval = 3 * heartbeatInterval

    public static let maxLiveCodesPerIssuer = 3
    public static let maxDeviceNameLength = 60
}

/// The three states the mock draws: a live code with a countdown, an expired
/// one struck through, and one already used.
public enum PairingCodeState: String, Sendable, Equatable {
    case live, expired, spent
}

public struct PairingCodeRecord: Sendable, Equatable {
    public let issuedAt: Date
    public let expiresAt: Date
    public let consumedAt: Date?

    public init(issuedAt: Date, expiresAt: Date, consumedAt: Date? = nil) {
        self.issuedAt = issuedAt
        self.expiresAt = expiresAt
        self.consumedAt = consumedAt
    }

    /// `spent` beats `expired`: a code that paired something and then aged out
    /// is not a code that timed out, and the two say different things to a user.
    public func state(at now: Date) -> PairingCodeState {
        if consumedAt != nil { return .spent }
        return now >= expiresAt ? .expired : .live
    }

    /// The source of `Expires in 4:51`, floored at zero.
    public func timeUntilExpiry(at now: Date) -> TimeInterval {
        max(0, expiresAt.timeIntervalSince(now))
    }
}

/// `291` -> `4:51`. Mono, per DESIGN.md §3: every number is mono.
public func formatCountdown(_ seconds: TimeInterval) -> String {
    let total = Int(seconds.rounded(.down))
    return String(format: "%d:%02d", total / 60, total % 60)
}

/// Why a redemption was refused.
///
/// The brief's first acceptance criterion is that an expired code is refused
/// *with a reason* — the reason is the criterion, not the refusal — so this
/// carries the evidence each refusal needs to render, never a bare boolean.
public enum RedeemRefusal: Sendable, Equatable {
    case malformed
    case lockedOut(until: Date)
    case unknown(attemptsRemaining: Int)
    case expired(issuedAt: Date, expiresAt: Date, attemptsRemaining: Int)
    case spent(consumedAt: Date, attemptsRemaining: Int)
}

public enum RedeemDecision: Sendable, Equatable {
    case accepted
    case refused(RedeemRefusal)
}

public struct RedeemAttemptState: Sendable, Equatable {
    /// Attempts already used by THIS redeeming device, including the one being
    /// decided. The caller increments unconditionally before deciding, so a
    /// wrong code and an expired code cost exactly the same — a counter that
    /// only rises on one branch is itself an oracle.
    public let attemptsUsed: Int
    public let lockedUntil: Date?

    public init(attemptsUsed: Int, lockedUntil: Date? = nil) {
        self.attemptsUsed = attemptsUsed
        self.lockedUntil = lockedUntil
    }
}

public func attemptsRemaining(attemptsUsed: Int) -> Int {
    max(0, PairingPolicy.maxRedeemAttempts - attemptsUsed)
}

/// The whole redemption rule, pure — the same decision `apps/api` makes.
///
/// On distinguishing `expired` from `unknown`: this does tell a guesser that
/// their guess named a real code. Unlike an email address, a pairing code is
/// not enumerable and carries no identity — with 43 bits and five attempts
/// inside a five-minute window the oracle is worth nothing, and the product
/// requirement ("That code expired at 14:26") is explicit. The
/// leak-equalisation rule that governs sign-in is deliberately not applied
/// here, and this comment is the stated reason rather than an oversight.
public func decideRedemption(
    submittedCode: String,
    record: PairingCodeRecord?,
    attempts: RedeemAttemptState,
    now: Date
) -> RedeemDecision {
    if let lockedUntil = attempts.lockedUntil, now < lockedUntil {
        return .refused(.lockedOut(until: lockedUntil))
    }

    let code = PairingCode.normalise(submittedCode)
    guard PairingCode.isWellFormed(code) else { return .refused(.malformed) }

    if attempts.attemptsUsed > PairingPolicy.maxRedeemAttempts {
        return .refused(.lockedOut(until: now.addingTimeInterval(PairingPolicy.redeemLockout)))
    }

    let remaining = attemptsRemaining(attemptsUsed: attempts.attemptsUsed)
    guard let record else { return .refused(.unknown(attemptsRemaining: remaining)) }

    switch record.state(at: now) {
    case .spent:
        return .refused(.spent(consumedAt: record.consumedAt ?? record.expiresAt,
                               attemptsRemaining: remaining))
    case .expired:
        return .refused(.expired(issuedAt: record.issuedAt,
                                 expiresAt: record.expiresAt,
                                 attemptsRemaining: remaining))
    case .live:
        return .accepted
    }
}

/// Reachability is a heartbeat, not a ping.
///
/// A machine that has missed three beats is unreachable — and is kept and
/// dimmed, never dropped: "a fleet that silently drops a machine is how a user
/// concludes the product is broken" (DESIGN.md §7).
public func isReachable(lastSeenAt: Date?, now: Date) -> Bool {
    guard let lastSeenAt else { return false }
    return now.timeIntervalSince(lastSeenAt) <= PairingPolicy.reachableWindow
}
