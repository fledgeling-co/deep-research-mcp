import Foundation
import Security

/// Where the paired-device credential lives, and nowhere else.
///
/// The credential is the 32 random bytes `POST /v1/pairing/redeem` hands back
/// once; the API stores only its HMAC. It is the whole of this device's
/// authority over a fleet — every route on `apps/api` resolves the fleet id from
/// it and never from a request body — so it is a password, not a preference.
///
/// **`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`**, and both halves are
/// deliberate. *After first unlock* because a widget timeline reload and a
/// background refresh both run with the device locked, and a credential that is
/// unreadable then produces a widget that says "not paired" on a paired phone.
/// *This device only* because a credential that rides an iCloud Keychain backup
/// to a second phone is a credential on a device that never paired and that the
/// fleet's owner never saw.
protocol CredentialStore {
    func read() -> String?
    func write(_ credential: String) throws
    func clear()
}

/// The real one.
struct KeychainCredentialStore: CredentialStore {
    /// Scoped to the app's own bundle identifier so a future sibling target
    /// cannot read this one's credential.
    private let service: String
    private let account: String

    init(service: String = Bundle.main.bundleIdentifier ?? "app.dossier.ios",
         account: String = "paired-device-credential") {
        self.service = service
        self.account = account
    }

    private var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    func read() -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let credential = String(data: data, encoding: .utf8),
              !credential.isEmpty
        else { return nil }
        return credential
    }

    func write(_ credential: String) throws {
        guard let data = credential.data(using: .utf8) else {
            throw CredentialStoreError.notStorable
        }
        // Delete-then-add rather than update: an update against an item stored
        // under a different accessibility class silently keeps the old class,
        // and the class is the security property here.
        SecItemDelete(baseQuery as CFDictionary)

        var query = baseQuery
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw CredentialStoreError.keychain(status) }
    }

    /// Idempotent. Unpairing a device that was never paired is not an error, and
    /// treating it as one turns "sign out" into a dead-end for anyone whose
    /// credential was already gone.
    func clear() {
        SecItemDelete(baseQuery as CFDictionary)
    }
}

enum CredentialStoreError: Error, Equatable {
    case notStorable
    case keychain(OSStatus)
}

/// An in-memory double, for tests and for previews. Never used in the app: the
/// only construction sites are the test target and `#Preview`.
final class InMemoryCredentialStore: CredentialStore, @unchecked Sendable {
    private var stored: String?
    private(set) var writeCount = 0

    init(seed: String? = nil) { stored = seed }

    func read() -> String? { stored }

    func write(_ credential: String) throws {
        stored = credential
        writeCount += 1
    }

    func clear() { stored = nil }
}
