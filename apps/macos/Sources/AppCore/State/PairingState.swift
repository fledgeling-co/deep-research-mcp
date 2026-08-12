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

    public init() {}

    public var current: PairingPhase { lock.withLock { phase } }

    public func publish(_ phase: PairingPhase) {
        lock.withLock { self.phase = phase }
    }
}
