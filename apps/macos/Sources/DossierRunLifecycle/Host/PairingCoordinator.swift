import Foundation
import AppCore

/// Issues a code and redeems it, so this Mac ends up in a fleet it can authenticate to.
///
/// Every guard in this feature lives here, and one of them is the reason the type
/// exists at all rather than the work sitting inline in `IntentRouter`.
///
/// ## The lock covers the check AND the claim, and that is the point
///
/// The stored-credential guard is **empty at the moment two attempts start**. Two
/// presses in one tick would both read "nothing stored", both call `codes`, and create
/// **two fleets** — the second credential overwriting the first and abandoning it. So
/// reading the store and claiming the in-flight flag happen inside one lock. Two steps
/// would be a time-of-check/time-of-use gap wide enough to lose a fleet through, and
/// the guard on its own does not close it.
public final class PairingCoordinator: @unchecked Sendable {

    /// What `start` decided. Returned rather than logged so the suite asserts the
    /// decision, and **no case carries a credential** — this value reaches
    /// `IntentRouter.Outcome` and through it `RunHost.TickReport`, which is a
    /// diagnostic surface.
    public enum StartOutcome: Equatable, Sendable {
        case started
        /// Bytes are on disk. Pairing again would abandon the fleet they belong to.
        case alreadyPaired
        /// One is in flight. The phase is deliberately left alone — the person asked
        /// twice and one of them is happening, so showing a refusal would be a lie
        /// about the attempt that is still running.
        case alreadyPairing
        /// Nothing was attempted and no request was built.
        case refused(String)
    }

    /// The one place this Mac's name is fitted to the contract's 60 characters.
    public static let maximumDeviceNameLength = 60

    private let lock = NSLock()
    private var inFlight = false

    private let transport: PairingTransport
    private let credential: DeviceCredential
    private let state: PairingState
    private let endpoint: @Sendable () -> String
    private let installationId: @Sendable () -> String
    private let machineName: @Sendable () -> String

    public init(
        transport: PairingTransport,
        credential: DeviceCredential = .shared,
        state: PairingState = .shared,
        endpoint: @escaping @Sendable () -> String,
        installationId: @escaping @Sendable () -> String,
        machineName: @escaping @Sendable () -> String
    ) {
        self.transport = transport
        self.credential = credential
        self.state = state
        self.endpoint = endpoint
        self.installationId = installationId
        self.machineName = machineName
    }

    /// The one the app runs: the real transport, this Mac's own settings, and the
    /// shared credential and pairing state every other surface already reads.
    ///
    /// A factory rather than a default argument because the settings object it needs
    /// is `UserDefaults`-backed, and a suite must never get one by accident.
    public static func live(
        machine: @escaping @Sendable () -> StatusSnapshot.Machine = { .thisMac },
        settings: ShellSettings = ShellSettings(store: UserDefaultsKeyValueStore())
    ) -> PairingCoordinator {
        PairingCoordinator(
            transport: CloudPairingTransport(),
            credential: .shared,
            state: .shared,
            endpoint: { settings.endpointURL },
            installationId: { settings.installationId() },
            machineName: { machine().name }
        )
    }

    @discardableResult
    public func start() -> StartOutcome {
        // Resolved before the lock is taken: it reaches no shared state, and a bad
        // endpoint must produce no request at all rather than a refused one.
        // `ProgressEndpoint.resolve` is the repo's existing answer to `URL(string:)`
        // happily accepting `javascript:` and `file:` from a field a person types into.
        guard let url = ProgressEndpoint.resolve(endpoint()) else {
            let sentence = "That server address isn't a web address this Mac can reach, so nothing was sent. Check it in Settings."
            state.publish(.refused(sentence))
            return .refused(sentence)
        }

        // The check and the claim, together.
        let claim: StartOutcome = lock.withLock {
            if credential.hasStoredCredential { return .alreadyPaired }
            if inFlight { return .alreadyPairing }
            inFlight = true
            return .started
        }
        guard claim == .started else { return claim }

        state.publish(.pairing(.issuing))
        transport.issue(to: url) { [weak self] outcome in
            guard let self else { return }
            switch outcome {
            case let .failed(message):
                self.finish(.refused(message))
            case let .issued(code):
                self.state.publish(.pairing(.redeeming(issuedAt: code.issuedAt)))
                let request = RedeemRequest(
                    name: Self.deviceName(self.machineName()),
                    code: code.code,
                    installationId: self.installationId()
                )
                self.transport.redeem(request, to: url) { [weak self] result in
                    self?.completeRedemption(result)
                }
            }
        }
        return .started
    }

    /// The credential is written **before** anything else observes the success, and
    /// before the intent that asked for this is consumed. The write is the commit
    /// point: a crash after it replays into the already-paired guard, which is
    /// correct, while a crash before it loses a credential and the replay makes a
    /// second fleet. That window is one Keychain call wide and cannot be closed from
    /// this side — the server offers no "have I already minted one for this device".
    private func completeRedemption(_ result: RedeemOutcome) {
        switch result {
        case let .paired(fleetId, credentialValue):
            do {
                try credential.adopt(credentialValue)
                lock.withLock { inFlight = false }
                state.paired(fleetId: fleetId)
            } catch {
                // The error is not interpolated: a Keychain failure stringifies with
                // an OSStatus and this sentence is rendered.
                finish(.refused("This Mac paired, but its credential could not be saved to the Keychain. Try again."))
            }
        case let .refused(reason, message):
            finish(.refused(Self.sentence(for: reason, serverMessage: message)))
        case let .failed(message):
            finish(.refused(message))
        }
    }

    /// Clears the latch and publishes, in that order, so a retry offered by the panel
    /// is never refused by a latch the person cannot see.
    private func finish(_ phase: PairingPhase) {
        lock.withLock { inFlight = false }
        state.publish(phase)
    }

    /// One sentence per reason, switched **without a `default`** so a reason added
    /// upstream stops this compiling rather than silently becoming "pairing failed".
    /// The reason is the acceptance criterion (`spec-DOS-pairing` A1), not the refusal.
    ///
    /// The server's own message is preferred where it has one, because it can say
    /// things this side cannot know — when a code expired, how many attempts are left.
    /// These are the fallbacks, and they are written for a Mac redeeming its **own**
    /// code, where several of these reasons mean something a person would not guess.
    static func sentence(for reason: RedeemRefusal, serverMessage: String) -> String {
        let trimmed = serverMessage.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
        switch reason {
        case .malformed:
            return "The fleet could not read the code this Mac generated. Nothing was paired — try again."
        case .lockedOut:
            return "Too many pairing attempts from this Mac. It can try again shortly; nothing was paired."
        case .unknown:
            return "The fleet had no record of the code this Mac had just been given. Nothing was paired — try again."
        case .expired:
            return "The code expired before this Mac could redeem it — the machine may have slept mid-pairing. Nothing was paired."
        case .spent:
            return "That code had already been used. Nothing was paired — try again for a fresh one."
        }
    }

    /// The contract takes 1–60 characters. An unnamed Mac sends the same default the
    /// rest of the product shows it as, rather than an empty string the server refuses.
    static func deviceName(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "This Mac" }
        return String(trimmed.prefix(maximumDeviceNameLength))
    }
}
