import Foundation
import Security

/// Provider keys, on this Mac.
///
/// **The key material never leaves the Keychain by this path.** The store's read
/// API returns a masked display string; the plaintext is reachable only through
/// `secret(for:)`, which exists for the run path and is called by nothing in
/// the UI. `KeysBudgetsModel` is built from `KeyPresence` values and has no way
/// to obtain a secret even by accident.
///
/// That split is the whole design. The alternative — a model holding the key so
/// a view "could" show it — puts a provider key in every SwiftUI diff, every
/// crash report that captures view state, and every `dump()` a future debugging
/// session reaches for.
///
/// Nothing about a key is written to `~/.dossier/status.json` or to an intent
/// file. Those are contracts read by the shell and by widgets; a secret in a
/// world-readable JSON file is a secret that has leaked (spec §3.3).

public struct KeyPresence: Equatable, Sendable {
    public let provider: String
    /// `sk-••••••••••••••••3f9a`, or nil when no key is set. Never the key.
    public let maskedKey: String?

    public init(provider: String, maskedKey: String?) {
        self.provider = provider
        self.maskedKey = maskedKey
    }

    public var isSet: Bool { maskedKey != nil }
}

/// The storage the key store writes through.
///
/// Protocol-fronted so tests drive an in-memory backend: a suite that has to
/// touch the real login Keychain is a suite that prompts for a password on CI
/// and pollutes the developer's own keychain with test entries.
public protocol SecretBackend: Sendable {
    func set(_ secret: String, account: String) throws
    func get(account: String) throws -> String?
    func delete(account: String) throws
    func accounts() throws -> [String]
}

public enum SecretBackendError: Error, Equatable {
    case osStatus(Int32)
    case notUTF8
}

/// The login Keychain, as a generic password per provider.
public struct KeychainSecretBackend: SecretBackend {
    /// One service for the whole app, one account per provider.
    public static let service = "app.dossier.mac.provider-key"

    public init() {}

    private func query(account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: account,
        ]
    }

    public func set(_ secret: String, account: String) throws {
        guard let data = secret.data(using: .utf8) else { throw SecretBackendError.notUTF8 }
        // Delete-then-add rather than SecItemUpdate: an update against a missing
        // item is errSecItemNotFound and the two-branch version of this has a
        // race between the check and the write.
        SecItemDelete(query(account: account) as CFDictionary)

        var attributes = query(account: account)
        attributes[kSecValueData as String] = data
        // `WhenUnlockedThisDeviceOnly`: a provider key must not ride an iCloud
        // Keychain sync to a machine the user did not put it on. Cloud sync of
        // SETTINGS is a product feature; cloud sync of KEYS is not, and this
        // attribute is where that distinction is actually enforced.
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly

        let status = SecItemAdd(attributes as CFDictionary, nil)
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

/// An in-memory backend for tests and previews. Never used by the app.
public final class InMemorySecretBackend: SecretBackend, @unchecked Sendable {
    private var storage: [String: String] = [:]
    private let lock = NSLock()

    public init() {}

    public func set(_ secret: String, account: String) throws {
        lock.lock(); defer { lock.unlock() }
        storage[account] = secret
    }

    public func get(account: String) throws -> String? {
        lock.lock(); defer { lock.unlock() }
        return storage[account]
    }

    public func delete(account: String) throws {
        lock.lock(); defer { lock.unlock() }
        storage.removeValue(forKey: account)
    }

    public func accounts() throws -> [String] {
        lock.lock(); defer { lock.unlock() }
        return storage.keys.sorted()
    }
}

public struct ProviderKeyStore: Sendable {
    private let backend: any SecretBackend

    public init(backend: any SecretBackend = KeychainSecretBackend()) {
        self.backend = backend
    }

    /// What each provider looks like on this machine. Masked, always.
    public func presence(for providers: [ProviderDescriptorLite]) -> [KeyPresence] {
        providers.map { descriptor in
            let secret = (try? backend.get(account: descriptor.id)) ?? nil
            guard let secret, !secret.isEmpty else {
                return KeyPresence(provider: descriptor.id, maskedKey: nil)
            }
            return KeyPresence(provider: descriptor.id, maskedKey: masked(secret, prefix: descriptor.keyPrefix))
        }
    }

    /// Store a key and hand back only what may be shown.
    @discardableResult
    public func store(_ key: String, for descriptor: ProviderDescriptorLite) throws -> KeyPresence {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            try backend.delete(account: descriptor.id)
            return KeyPresence(provider: descriptor.id, maskedKey: nil)
        }
        try backend.set(trimmed, account: descriptor.id)
        return KeyPresence(provider: descriptor.id, maskedKey: masked(trimmed, prefix: descriptor.keyPrefix))
    }

    public func remove(_ descriptor: ProviderDescriptorLite) throws {
        try backend.delete(account: descriptor.id)
    }

    /// The plaintext, for the code that actually makes the paid call.
    ///
    /// Deliberately not surfaced through any presentation type. A view builds
    /// from `KeyPresence`, which cannot carry one.
    public func secret(for descriptor: ProviderDescriptorLite) throws -> String? {
        try backend.get(account: descriptor.id)
    }

    /// Total rendered width, whatever the real key's length.
    ///
    /// DESIGN.md §7's "fixed bullet run" is a security property rather than a
    /// layout one: a run whose length tracked the key's would publish that
    /// length. Matches `maskKey` in `packages/contract` and `KeyMask` in
    /// `packages/dossier-kit`, all three pinned to 23.
    public static let maskedWidth = 23

    public func masked(_ key: String, prefix: String) -> String {
        Self.mask(key, prefix: prefix)
    }

    public static func mask(_ key: String, prefix: String) -> String {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let last4 = trimmed.count >= 4
            ? String(trimmed.suffix(4))
            : String(repeating: "•", count: 4 - trimmed.count) + trimmed
        let bullets = max(4, maskedWidth - prefix.count - last4.count)
        return prefix + String(repeating: "•", count: bullets) + last4
    }
}

/// The provider facts the store needs, without depending on the wire package.
///
/// `AppCore` imports no other module by design (its `Package.swift` target has
/// no dependencies), so the descriptor is restated here rather than imported
/// from `DossierKit`. `KeysBudgetsModelTests` pins the two lists to each other
/// so the restatement cannot drift into a second opinion.
public struct ProviderDescriptorLite: Equatable, Sendable, Identifiable {
    public let id: String
    public let label: String
    public let consoleURL: String
    public let keyPrefix: String
    public let optionalNote: String?

    public init(id: String, label: String, consoleURL: String, keyPrefix: String, optionalNote: String?) {
        self.id = id
        self.label = label
        self.consoleURL = consoleURL
        self.keyPrefix = keyPrefix
        self.optionalNote = optionalNote
    }

    public static let all: [ProviderDescriptorLite] = [
        .init(id: "gemini", label: "Google Gemini",
              consoleURL: "https://aistudio.google.com/apikey",
              keyPrefix: "sk-", optionalNote: nil),
        .init(id: "perplexity", label: "Perplexity",
              consoleURL: "https://www.perplexity.ai/settings/api",
              keyPrefix: "pplx-", optionalNote: nil),
        .init(id: "openai", label: "OpenAI",
              consoleURL: "https://platform.openai.com/api-keys",
              keyPrefix: "sk-proj-", optionalNote: nil),
        .init(id: "xai", label: "xAI",
              consoleURL: "https://console.x.ai",
              keyPrefix: "xai-",
              optionalNote: "Needed only for live X search. Everything else works without it."),
        .init(id: "vercel", label: "Vercel AI Gateway",
              consoleURL: "https://vercel.com/account/tokens",
              keyPrefix: "vck_",
              optionalNote: "Only needed to run through the AI SDK rather than a signed-in CLI."),
    ]
}
