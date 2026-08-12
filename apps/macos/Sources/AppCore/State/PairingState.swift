import Foundation

/// How far along a pairing is, for the one surface that draws it.
///
/// The step is an enum rather than a string so the copy lives in one place and cannot
/// drift between the host that sets it and the panel that renders it — the same reason
/// `DeviceCredential.rejectedMessage` is written once.
public enum PairingStep: Equatable, Sendable {
    /// The button was pressed and the intent written. The host has not picked it up
    /// yet, and saying so is true — up to one tick can pass before it does.
    case requested
    /// Asking for a code, which is the call that creates the fleet.
    case issuing
    /// Redeeming it. `issuedAt` is the wire's own timestamp, so the line states
    /// evidence rather than a guess.
    case redeeming(issuedAt: Int)
}

/// Where a pairing has got to.
///
/// **Success is deliberately not a case here.** A paired Mac is one with a credential
/// in the Keychain, and `DeviceCredential` is already the single answer to that
/// question — a second flag saying the same thing is a second source of truth that can
/// disagree with the first. So this returns to `idle` on success and the credential
/// speaks for itself.
public enum PairingPhase: Equatable, Sendable {
    case idle
    case pairing(PairingStep)
    /// The sentence a person reads. Never carries a credential, and has no case that
    /// could: a refusal by definition produced none.
    case refused(String)
}

/// The pairing's published position, written by the host and read by the shell.
///
/// This exists because the credential is not the whole story: *in flight* and
/// *refused* are real states that are not in the Keychain and cannot be inferred from
/// it. It mirrors `DeviceCredential.shared` exactly — a lock-guarded holder in
/// `AppCore` that both sides already reach — so the shell learns the outcome on the
/// tick it already runs, and no new channel is built for it.
///
/// **It holds no credential and has no case that could carry one.** The success path
/// writes the credential to the Keychain and this back to `.idle`.
public final class PairingState: @unchecked Sendable {

    /// One Mac, one pairing, one published position.
    public static let shared = PairingState()

    private let lock = NSLock()
    private var phase: PairingPhase = .idle
    private var fleetId: String?

    public init() {}

    public var current: PairingPhase { lock.withLock { phase } }

    /// The fleet this Mac joined, **for this launch only**.
    ///
    /// Held in memory and deliberately not persisted. `spec-DOS-pairing` §3.7 makes
    /// the credential the whole of this machine's authority over a fleet, so a fleet
    /// id written beside it would be a second thing claiming to say which fleet this
    /// Mac belongs to — and the two can disagree. It is shown because a person may
    /// need to read it aloud, and after a relaunch the panel simply says paired
    /// without it. Reading it back is the fleet read, which is `DOS-pairing`'s.
    public var lastFleetId: String? { lock.withLock { fleetId } }

    public func publish(_ phase: PairingPhase) {
        lock.withLock { self.phase = phase }
    }

    /// Success: the fleet is recorded for display and the phase returns to idle,
    /// because from here on the credential is what says this Mac is paired.
    public func paired(fleetId: String) {
        lock.withLock {
            self.fleetId = fleetId
            self.phase = .idle
        }
    }
}
