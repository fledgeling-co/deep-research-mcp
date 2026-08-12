import Foundation
import AppCore

/// Performs the vault calls this Mac records intents for, and holds the board it
/// last read.
///
/// `DOS-macos-settings-wires` gave the shell `depositKey` and `revokeKey` and
/// `IntentRouter` consumed both and named an owner. This is that owner. Every
/// guard lives here, and so does the whole lifetime of the one plaintext this
/// product deliberately sends somewhere it can be read.
///
/// ## The plaintext's lifetime is one function
///
/// A provider key is read from the Keychain inside `deposit(provider:)`, encoded
/// into a request body, and handed to the transport. It is a `let` in a scope
/// that ends there: it is never a property of this type, never returned, never
/// in an outcome, and never in a notice. `VaultCredentialLeakTests` carries a
/// sentinel through every path here to keep that true.
///
/// ## Nothing here waits
///
/// Every call resumes a task and returns, so `RunHost.tick` is never held by a
/// vault request. A Mac with no network keeps running research locally and the
/// board keeps saying what it last knew — offline is this product's free tier
/// rather than an error state, and this type may not be the thing that changes
/// that.
public final class VaultCoordinator: @unchecked Sendable {

    /// What a requested call decided. **No case carries a key or a credential**,
    /// and none can: this value reaches `IntentRouter.Outcome` and through it
    /// `RunHost.TickReport`, which is a diagnostic surface — the rule
    /// `spec-DOS-mac-pairing-redeem` D7 established and this feature inherits
    /// with one more secret in play.
    public enum RequestOutcome: Equatable, Sendable {
        /// The request was built and is on its way. Nothing has come back yet.
        case started
        /// Nothing was attempted and no request was built.
        case refused(String)
    }

    private let lock = NSLock()
    /// Providers with a call in flight. Published so the board can show a
    /// working state rather than appearing to have ignored the press, and used
    /// to refuse a second call for the same provider while the first is running.
    private var inFlight: Set<String> = []
    private var board: StatusSnapshot.VaultStatus = .unreported
    private var pendingNotices: [String] = []
    private var statusReadInFlight = false

    private let transport: any VaultTransport
    private let credential: DeviceCredential
    private let keys: ProviderKeyStore
    private let endpoint: @Sendable () -> String

    public init(
        transport: any VaultTransport,
        credential: DeviceCredential = .shared,
        keys: ProviderKeyStore = ProviderKeyStore(),
        endpoint: @escaping @Sendable () -> String
    ) {
        self.transport = transport
        self.credential = credential
        self.keys = keys
        self.endpoint = endpoint
    }

    /// The one the app runs.
    ///
    /// A factory rather than a default argument for `PairingCoordinator.live`'s
    /// reason: the settings object is `UserDefaults`-backed and a suite must
    /// never get one by accident.
    public static func live(
        settings: ShellSettings = ShellSettings(store: UserDefaultsKeyValueStore())
    ) -> VaultCoordinator {
        VaultCoordinator(
            transport: CloudVaultTransport(),
            credential: .shared,
            keys: ProviderKeyStore(),
            endpoint: { settings.endpointURL }
        )
    }

    // MARK: - What the board says

    /// The board as this Mac last read it.
    ///
    /// `.unreported` until a `GET` answers, and **never synthesised**. A Mac with
    /// no credential, no endpoint or no answer keeps `.unreported`, which renders
    /// as *"has not been told"* — not `absent`, which renders as **"Not
    /// deposited"** and would invite somebody to re-deposit a key that is already
    /// held. Same distinction `StatusSnapshot.account` draws for itself.
    public var latest: StatusSnapshot.VaultStatus {
        lock.withLock {
            var out = board
            out.pending = inFlight.sorted()
            return out
        }
    }

    /// The refusals this coordinator owes a person, drained.
    ///
    /// Drained rather than latched here because `HostNotices` is what latches —
    /// it holds events for the life of the process, deduplicated and capped, and
    /// a second latch in front of it would double the retention nobody asked for.
    public func drainNotices() -> [String] {
        lock.withLock {
            let out = pendingNotices
            pendingNotices = []
            return out
        }
    }

    // MARK: - The tick's read

    /// Read the board. Best-effort, and quiet: a failed read is not a refusal,
    /// because nobody asked for it.
    ///
    /// A read already in flight is not repeated. The tick runs every few seconds
    /// and a slow server would otherwise stack one request per tick against a
    /// route every client's budgets screen already polls.
    public func refresh() {
        guard !credential.isRejected else { return }
        guard let url = ProgressEndpoint.resolve(endpoint()) else { return }
        guard let bearer = credential.current else { return }

        let claimed: Bool = lock.withLock {
            if statusReadInFlight { return false }
            statusReadInFlight = true
            return true
        }
        guard claimed else { return }

        transport.status(endpoint: url, credential: bearer) { [weak self] outcome in
            guard let self else { return }
            self.lock.withLock { self.statusReadInFlight = false }
            switch outcome {
            case let .ok(status):
                self.lock.withLock { self.board = status }
            case .unauthorised:
                self.rejectCredential()
            case .refused, .notFound, .failed:
                // Deliberately silent. The board keeps what it last knew and
                // `StatusSnapshot.freshness` already makes staleness visible
                // within thirty seconds; a row on every tick while a server is
                // down would be a log, not a notice.
                return
            }
        }
    }

    // MARK: - Deposit

    /// Send the key this Mac already holds for `provider`.
    ///
    /// The plaintext is read here and nowhere else, and the read happens **after**
    /// every guard has passed, so a refused deposit never touches the Keychain at
    /// all.
    @discardableResult
    public func deposit(provider: String) -> RequestOutcome {
        guard let context = resolve() else {
            return refuse(unresolvedReason())
        }
        guard let descriptor = ProviderDescriptorLite.all.first(where: { $0.id == provider }) else {
            // Narrowed on this side as well as the server's, which refuses an
            // unknown provider with a 404. A request nobody can honour is better
            // not sent.
            return refuse("This Mac does not recognise \(provider) as a provider it can deposit a key for.")
        }

        let secret: String?
        do {
            secret = try keys.secret(for: descriptor)
        } catch {
            // The error is not interpolated: a Keychain failure stringifies with
            // an OSStatus, and the habit of interpolating whole errors into
            // rendered sentences is how a value eventually rides along with one.
            return refuse("This Mac could not read its \(descriptor.label) key from the Keychain. Nothing was sent.")
        }
        guard let key = secret, !key.isEmpty else {
            return refuse("There is no \(descriptor.label) key on this Mac to deposit. Add one in Keys first.")
        }

        guard claim(provider) else {
            return .refused("A \(descriptor.label) request is already on its way.")
        }

        transport.deposit(
            provider: provider,
            key: key,
            disclosureVersion: VaultDisclosure.version,
            endpoint: context.url,
            credential: context.bearer
        ) { [weak self] outcome in
            self?.settle(outcome, provider: provider, label: descriptor.label, request: .deposit)
        }
        return .started
    }

    // MARK: - Revoke

    /// Destroy the server's copy of a key.
    @discardableResult
    public func revoke(provider: String) -> RequestOutcome {
        guard let context = resolve() else {
            return refuse(unresolvedReason())
        }
        let label = VaultBoard.label(for: provider)
        guard claim(provider) else {
            return .refused("A \(label) request is already on its way.")
        }

        // No reason is sent. `RevokeKeyDto.reason` is optional and the sheet
        // collects nothing — inventing a machine-written reason would put a
        // sentence nobody typed into a record a person reads back.
        transport.revoke(
            provider: provider,
            reason: nil,
            endpoint: context.url,
            credential: context.bearer
        ) { [weak self] outcome in
            self?.settle(outcome, provider: provider, label: label, request: .revoke)
        }
        return .started
    }

    // MARK: - Guards, shared by both writes

    private struct Context {
        let url: URL
        let bearer: String
    }

    /// The three guards every write shares, in the order their answers differ.
    ///
    /// A malformed endpoint yields **no request at all** — `ProgressEndpoint.resolve`
    /// is the repo's existing answer to `URL(string:)` happily producing
    /// `javascript:` and `file:` URLs from a settings field a person types into.
    private func resolve() -> Context? {
        guard !credential.isRejected,
              let url = ProgressEndpoint.resolve(endpoint()),
              let bearer = credential.current
        else { return nil }
        return Context(url: url, bearer: bearer)
    }

    /// Which of the three failed, said in the words a person can act on.
    private func unresolvedReason() -> String {
        if credential.isRejected { return DeviceCredential.rejectedMessage }
        if ProgressEndpoint.resolve(endpoint()) == nil {
            return "That server address isn't a web address this Mac can reach, so nothing was sent. Check it in Settings."
        }
        return "This Mac is not paired with a fleet, so it has nowhere to deposit a key. Pair it first."
    }

    /// Claim the provider, or refuse because a call for it is already running.
    private func claim(_ provider: String) -> Bool {
        lock.withLock {
            guard !inFlight.contains(provider) else { return false }
            inFlight.insert(provider)
            return true
        }
    }

    /// A refusal decided **before** anything was sent.
    ///
    /// It is deliberately not added to `pendingNotices`. This answer is returned
    /// synchronously to `IntentRouter`, which turns it into `.refusedVault`, and
    /// `TickReport.refusals` already carries that to the attention list. Posting
    /// it here as well would give one fact two producers — `HostNotices` would
    /// deduplicate it by message, so the bug would be invisible rather than
    /// absent, which is the worse of the two.
    ///
    /// Only failures that arrive **after** the request left — where there is no
    /// outcome to return to — go through `release` and `rejectCredential`.
    private func refuse(_ sentence: String) -> RequestOutcome {
        .refused(sentence)
    }

    /// What the server said, turned into a board or a sentence.
    ///
    /// Switched **without a `default`**, so an outcome added later stops this
    /// compiling rather than silently becoming "something went wrong".
    private func settle(
        _ outcome: VaultOutcome,
        provider: String,
        label: String,
        request: VaultRequest
    ) {
        switch outcome {
        case let .ok(status):
            lock.withLock {
                board = status
                inFlight.remove(provider)
            }
        case let .refused(reason):
            release(provider, saying: reason)
        case let .notFound(reason):
            release(provider, saying: verb(request, label) + " " + reason)
        case .unauthorised:
            lock.withLock { inFlight.remove(provider) }
            rejectCredential()
        case let .failed(reason):
            release(provider, saying: verb(request, label) + " " + reason)
        }
    }

    /// The half of the sentence this side owns: what was being attempted.
    private func verb(_ request: VaultRequest, _ label: String) -> String {
        switch request {
        case .deposit: return "Your \(label) key was not deposited."
        case .revoke: return "Your \(label) key was not revoked."
        }
    }

    private func release(_ provider: String, saying sentence: String) {
        lock.withLock {
            inFlight.remove(provider)
            pendingNotices.append(sentence)
        }
    }

    /// Taken **outside** this type's lock, deliberately: `DeviceCredential` holds
    /// one of its own, and two locks acquired in two orders across two queues is
    /// the deadlock this arrangement is one line away from. The comment is
    /// `RunProgressReporter`'s and so is the handler — there is exactly one
    /// verdict about whether this Mac is paired, and agent mode, the vault row
    /// and the progress reporter all read it.
    private func rejectCredential() {
        credential.reject()
        lock.withLock { pendingNotices.append(DeviceCredential.rejectedMessage) }
    }
}
