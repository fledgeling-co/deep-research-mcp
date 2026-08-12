import Foundation
import Security

/// This Mac's paired-device credential, and the one place anything reads it.
///
/// The credential is the 32 random bytes `POST /v1/pairing/redeem` hands back
/// once; `apps/api` stores only its HMAC and resolves the fleet id from it on
/// every device-scoped route. It is the whole of this machine's authority over a
/// fleet — a password, not a preference (`spec-DOS-pairing` §3.7).
///
/// Three shipped features read it: the run host's progress reporter, the local
/// `dossier-app-mcp` host, and the cloud half of a vault deposit. They read it
/// **here**. Three storage choices would be this repo's two-device-tables mistake
/// with a credential attached, and the orchestrator already spent a merge order
/// on that lesson.
///
/// ## Where the bytes come from is deliberately not here
///
/// Acquiring a credential means redeeming a code against `apps/api`, which is a
/// network call and a surface the mocks draw only as an *issuer*. That is
/// `DOS-pairing`'s. This file stores, reads and removes; it opens no socket, and
/// `ShellStore`'s rule — the shell reads status and writes intents — is untouched
/// by a Keychain lookup.

// MARK: - Storage

/// The Keychain, as one generic password per account, under the credential's own
/// service.
///
/// A separate service from `KeychainSecretBackend`'s and not a reserved account
/// name inside it: `SecretBackend.accounts()` returns every account under a
/// service, so a device credential sharing the provider-key service is one
/// refactor away from being listed as a key, masked as `sk-••••3f9a`, or swept
/// into a scan that was written for provider secrets.
public struct KeychainDeviceCredentialBackend: SecretBackend {
    public static let service = "app.dossier.mac.device-credential"

    /// The accessibility class, named once so a test can assert the property
    /// rather than the prose about it.
    ///
    /// **After first unlock**, not `WhenUnlocked`. This Mac keeps running with
    /// the window closed and keeps accepting jobs from paired devices, `HostTicker`
    /// fires every five seconds whether or not anybody is at the machine, and a
    /// research run finishes — and reports the members that end a phone's Live
    /// Activity — at exactly the hour the screen is locked. A `WhenUnlocked`
    /// credential would make progress reporting stop on a locked Mac, which is
    /// the state the feature exists to survive.
    ///
    /// **This device only**, so it cannot ride an iCloud Keychain sync to a second
    /// Mac. That machine never paired and the fleet's owner never saw it.
    ///
    /// Provider keys take `WhenUnlockedThisDeviceOnly` and keep it: nothing spends
    /// a provider key while the screen is locked, so the tighter class is free
    /// there and is not free here.
    public static let accessibility = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

    public init() {}

    private func query(account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: account,
        ]
    }

    /// The dictionary `set` hands to `SecItemAdd`, built here rather than inline
    /// so the security property is assertable without a live round trip.
    ///
    /// A suite that wrote to the real login Keychain would prompt on CI and leave
    /// test entries in a developer's own keychain — the reason `SecretBackend`
    /// exists at all. So the app uses this backend and every test uses
    /// `InMemorySecretBackend`, and what is asserted here is the attributes.
    public func addAttributes(for secret: String, account: String) -> [String: Any] {
        var attributes = query(account: account)
        attributes[kSecValueData as String] = Data(secret.utf8)
        attributes[kSecAttrAccessible as String] = Self.accessibility
        return attributes
    }

    public func set(_ secret: String, account: String) throws {
        guard secret.data(using: .utf8) != nil else { throw SecretBackendError.notUTF8 }
        // Delete-then-add rather than SecItemUpdate: an update against an item
        // stored under a different accessibility class silently keeps the old
        // class, and the class is the security property here.
        SecItemDelete(query(account: account) as CFDictionary)

        let status = SecItemAdd(addAttributes(for: secret, account: account) as CFDictionary, nil)
        guard status == errSecSuccess else { throw SecretBackendError.osStatus(status) }
    }

    public func get(account: String) throws -> String? {
        var attributes = query(account: account)
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne

        var item: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw SecretBackendError.osStatus(status) }
        guard let data = item as? Data, let string = String(data: data, encoding: .utf8) else {
            throw SecretBackendError.notUTF8
        }
        return string
    }

    public func delete(account: String) throws {
        let status = SecItemDelete(query(account: account) as CFDictionary)
        // Deleting something already absent is the outcome the caller wanted.
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw SecretBackendError.osStatus(status)
        }
    }

    public func accounts() throws -> [String] {
        var attributes: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        attributes[kSecReturnData as String] = false

        var item: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &item)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess else { throw SecretBackendError.osStatus(status) }
        let rows = item as? [[String: Any]] ?? []
        return rows.compactMap { $0[kSecAttrAccount as String] as? String }
    }
}

/// Reads and writes the two secrets this machine holds about itself.
///
/// Two accounts under one service, because they are the same kind of thing — a
/// secret about this installation rather than about a provider — and they are
/// removed together when the Mac is unpaired.
public struct DeviceCredentialStore: Sendable {
    /// The paired-device credential. Never rendered.
    public static let credentialAccount = "paired-device-credential"
    /// The bearer an agent on this machine presents to the local MCP server.
    /// Rendered — that is its whole job.
    public static let accessTokenAccount = "app-mcp-access-token"

    private let backend: any SecretBackend

    public init(backend: any SecretBackend = KeychainDeviceCredentialBackend()) {
        self.backend = backend
    }

    /// Nil for absent, unreadable, or stored-but-empty. A stored empty string is
    /// not a credential and treating it as one would produce a request with an
    /// `Authorization: Bearer ` header, which reads to a server as a malformed
    /// caller rather than as an unpaired one.
    public func credential() -> String? {
        nonEmpty((try? backend.get(account: Self.credentialAccount)) ?? nil)
    }

    public func write(credential: String) throws {
        try backend.set(credential, account: Self.credentialAccount)
    }

    public func accessToken() -> String? {
        nonEmpty((try? backend.get(account: Self.accessTokenAccount)) ?? nil)
    }

    public func write(accessToken: String) throws {
        try backend.set(accessToken, account: Self.accessTokenAccount)
    }

    /// Unpair. Idempotent in both halves: removing a credential that was never
    /// there is the outcome the caller wanted, and treating it as an error turns
    /// "unpair" into a dead end for anybody whose credential was already gone.
    public func clear() {
        try? backend.delete(account: Self.credentialAccount)
        try? backend.delete(account: Self.accessTokenAccount)
    }

    private func nonEmpty(_ value: String?) -> String? {
        guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return nil
        }
        return value
    }
}

// MARK: - The reader the seams take

/// What this Mac can prove about itself right now.
///
/// `current` is nil for two different reasons and the difference is a sentence a
/// person can act on, so the reason is carried rather than collapsed.
public enum DeviceCredentialState: Equatable, Sendable {
    /// Nothing is stored. This Mac has never paired, or was unpaired.
    case absent
    /// Stored and usable as far as this machine can tell.
    case present(String)
    /// The fleet answered 401/403. The bytes are still on disk; see `reject()`.
    case rejected
}

/// The one reader, and the one place a rejection is remembered.
///
/// ## Absent, rejected, and why "stale" is not a third state
///
/// A credential revoked at the registry is byte-identical to a live one. There is
/// no expiry inside it and no route that asks "is this still good", so staleness
/// is **not locally detectable** — it is discovered only as a rejection. That is
/// why there is no validity probe here: the 401 handler is the entire staleness
/// policy, and a periodic check would be inventing an answer `apps/api` does not
/// offer.
///
/// ## The 401 policy is `RunProgressReporter`'s, moved down rather than copied
///
/// `RunProgressReporter` already decided it: a rejected credential does not become
/// valid by being retried, and retrying one every five seconds is a client
/// attacking its own server. It latches, says why, and stops. That handler is
/// still the only one; the latch lives here so agent mode and the vault row can
/// see the same verdict instead of each forming their own.
///
/// **A rejection does not delete anything.** A deployment answering 401 through a
/// bad minute — a rolled signing secret, a misrouted proxy — would otherwise log
/// this Mac out permanently, and re-pairing needs a code somebody has to be
/// present to read aloud. `DOS-pairing`'s own build produced exactly that 401
/// (`PairingSecrets` was per-module, so every request after a pair failed). The
/// latch is memory and clears on relaunch, which costs one request and avoids
/// persisting a verdict about somebody else's server.
public final class DeviceCredential: @unchecked Sendable {

    /// One Mac, one credential, one verdict about it — so the reporter's latch and
    /// the Settings row are looking at the same object rather than at two copies
    /// that agree only by accident.
    public static let shared = DeviceCredential()

    /// The sentence every surface uses for a rejected credential. Written once,
    /// here, for the reason `AppMCPHostRefusal.message` gives about its own: a row
    /// that says one thing and a reporter that says another are two bugs to fix
    /// when the wording changes.
    public static let rejectedMessage = "The fleet rejected this Mac's credential."

    private let store: DeviceCredentialStore
    private let makeToken: @Sendable () -> String
    private let lock = NSLock()
    private var rejected = false

    public init(
        store: DeviceCredentialStore = DeviceCredentialStore(),
        makeToken: @escaping @Sendable () -> String = { DeviceCredential.randomToken() }
    ) {
        self.store = store
        self.makeToken = makeToken
    }

    public var state: DeviceCredentialState {
        if isRejected { return .rejected }
        guard let credential = store.credential() else { return .absent }
        return .present(credential)
    }

    /// The credential, or nil when there is none to use — absent and rejected
    /// both answer nil, because a caller about to build a request has the same
    /// thing to do in either case.
    public var current: String? {
        if case let .present(credential) = state { return credential }
        return nil
    }

    public var isRejected: Bool { lock.withLock { rejected } }

    /// Whether bytes are stored **regardless of the rejection latch**.
    ///
    /// Deliberately not `state != .absent`, and the difference is the whole of the
    /// re-pairing guard. `current` answers nil for absent *and* rejected, because a
    /// caller about to build a request has the same thing to do either way. A caller
    /// about to **create a new fleet** does not: pairing again while bytes are on disk
    /// abandons the fleet those bytes belong to, along with its reports, its budgets
    /// and every phone paired to it.
    ///
    /// A rejection is a latch in memory that clears on relaunch, and a revoked
    /// credential is byte-identical to a live one — staleness is not locally
    /// detectable (D4 above). So if `rejected` were treated as "nothing stored", one
    /// transient 401 through a bad minute would be enough to orphan a fleet, which is
    /// exactly the harm `reject()` refuses to make destructive.
    public var hasStoredCredential: Bool { store.credential() != nil }

    /// The 401 handler's landing place. Idempotent.
    public func reject() {
        lock.withLock { rejected = true }
    }

    /// Store a credential and clear any standing rejection — a new credential has
    /// not been rejected, and carrying the old verdict forward would make a
    /// successful re-pair look like a failed one.
    public func adopt(_ credential: String) throws {
        try store.write(credential: credential)
        lock.withLock { rejected = false }
    }

    /// Unpair: the credential and the agent token go, and the latch resets.
    public func clear() {
        store.clear()
        lock.withLock { rejected = false }
    }

    /// The bearer an agent presents to this machine's local MCP server.
    ///
    /// Minted here rather than fetched: nothing outside this Mac issues it and
    /// nothing outside this Mac verifies it, so there is nobody to ask. Minted
    /// **once** and stored, because a token that changed on every read would
    /// invalidate the snippet somebody pasted into their agent's config a minute
    /// earlier.
    ///
    /// Not gated on the credential. It is a different secret with a different
    /// audience, and `AppMCPHostPlan` refuses on the credential first anyway.
    public func accessToken() -> String {
        lock.lock()
        defer { lock.unlock() }
        if let existing = store.accessToken() { return existing }
        let minted = makeToken()
        try? store.write(accessToken: minted)
        // A Keychain that refused the write still yields a usable token for this
        // launch. The alternative is agent mode failing for a reason the person
        // cannot act on, and the cost of a fresh token next launch is one paste.
        return minted
    }

    /// 32 bytes, base64url, no padding.
    ///
    /// `SystemRandomNumberGenerator` — the CSPRNG — never `Int.random(in:)` over a
    /// character set, which is the modulo-bias mistake `spec-DOS-pairing` §3.2
    /// names for the pairing alphabet and which matters at least as much for a
    /// bearer token.
    public static func randomToken() -> String {
        var generator = SystemRandomNumberGenerator()
        var bytes = [UInt8]()
        bytes.reserveCapacity(32)
        for _ in 0..<4 {
            withUnsafeBytes(of: generator.next()) { bytes.append(contentsOf: $0) }
        }
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// A credential held in memory and nowhere else, for tests and previews.
    ///
    /// Never used by the app — the only construction sites are test targets — and
    /// it exists so a suite can say "this Mac is paired" without a Keychain,
    /// exactly as `InMemorySecretBackend` lets one say "this Mac has a key".
    public static func stub(_ credential: String?) -> DeviceCredential {
        let backend = InMemorySecretBackend()
        if let credential, !credential.isEmpty {
            try? backend.set(credential, account: DeviceCredentialStore.credentialAccount)
        }
        return DeviceCredential(store: DeviceCredentialStore(backend: backend))
    }
}
