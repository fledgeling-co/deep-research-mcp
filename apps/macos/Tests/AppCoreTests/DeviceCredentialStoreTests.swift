import XCTest
@testable import AppCore

/// Where this Mac's credential lives, and what the Keychain is asked for.
///
/// The live round trip is deliberately not here. `SecretBackend` exists because a
/// suite that touches the real login Keychain prompts for a password on CI and
/// leaves test entries in a developer's own keychain — so the app uses the
/// Keychain backend, every test uses `InMemorySecretBackend`, and what is asserted
/// about the Keychain is the attribute dictionary, which is where the security
/// property actually lives. `KeychainCredentialStore` on the phone makes the same
/// trade for the same reason.
final class DeviceCredentialStoreTests: XCTestCase {

    // MARK: - A2 · the accessibility class

    func testCredentialIsWrittenAfterFirstUnlockThisDeviceOnly() {
        let backend = KeychainDeviceCredentialBackend()
        let attributes = backend.addAttributes(for: "dev_abc", account: "paired-device-credential")

        XCTAssertEqual(
            attributes[kSecAttrAccessible as String] as! CFString,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            "A WhenUnlocked credential is unreadable on a locked Mac, which is exactly "
                + "when a long run finishes and reports its terminal members."
        )
        XCTAssertEqual(attributes[kSecClass as String] as! CFString, kSecClassGenericPassword)
        XCTAssertEqual(
            attributes[kSecAttrService as String] as? String,
            KeychainDeviceCredentialBackend.service
        )
    }

    /// The two classes differ on purpose. If somebody ever "tidies" them into one,
    /// this is what says which way the tidying went.
    func testProviderKeysKeepTheTighterClass() {
        XCTAssertEqual(
            KeychainDeviceCredentialBackend.accessibility,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        )
        // Nothing spends a provider key while the screen is locked, so the tighter
        // class is free there — and is not free for the credential.
        XCTAssertNotEqual(
            KeychainDeviceCredentialBackend.accessibility,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        )
    }

    // MARK: - A3 · not the provider-key service

    func testCredentialServiceIsNotTheProviderKeyService() {
        XCTAssertNotEqual(
            KeychainDeviceCredentialBackend.service,
            KeychainSecretBackend.service,
            "One service with a reserved account name would let SecretBackend.accounts() "
                + "list a device credential among provider keys."
        )
    }

    func testACredentialNeverAppearsInAProviderKeyListing() throws {
        // Two stores over two backends, as the app has them.
        let providerBackend = InMemorySecretBackend()
        let credentialBackend = InMemorySecretBackend()
        let keys = ProviderKeyStore(backend: providerBackend)
        let credentials = DeviceCredentialStore(backend: credentialBackend)

        try keys.store("sk-proj-live-0000000000000000abcd", for: ProviderDescriptorLite.all[2])
        try credentials.write(credential: "dev_0123456789abcdef")

        XCTAssertEqual(try providerBackend.accounts(), ["openai"])
        XCTAssertFalse(try providerBackend.accounts().contains(DeviceCredentialStore.credentialAccount))

        // And the presence listing the Keys screen builds cannot see it either.
        let presence = keys.presence(for: ProviderDescriptorLite.all)
        XCTAssertEqual(presence.filter(\.isSet).map(\.provider), ["openai"])
    }

    // MARK: - A1 · one store

    /// The only two places in the app that speak to the Keychain directly.
    ///
    /// A third would be a third storage decision, which is this repo's
    /// two-device-tables mistake with a secret attached. Scanned rather than
    /// asserted in prose, because prose does not fail a build.
    func testOnlyTwoFilesReachTheKeychain() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/AppCoreTests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/apps/macos
            .appendingPathComponent("Sources")

        var touching: [String] = []
        let enumerator = FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)
        while let url = enumerator?.nextObject() as? URL {
            guard url.pathExtension == "swift" else { continue }
            let text = try String(contentsOf: url, encoding: .utf8)
            if text.contains("kSecClassGenericPassword") {
                touching.append(url.lastPathComponent)
            }
        }

        XCTAssertEqual(
            touching.sorted(),
            ["DeviceCredentialStore.swift", "ProviderKeyStore.swift"],
            "A new file reaching the Keychain is a new storage decision — say why in a spec first."
        )
    }

    // MARK: - A8 · unpair

    func testClearRemovesBothSecretsAndIsIdempotent() throws {
        let backend = InMemorySecretBackend()
        let store = DeviceCredentialStore(backend: backend)

        try store.write(credential: "dev_abc")
        try store.write(accessToken: "tok_abc")
        XCTAssertEqual(store.credential(), "dev_abc")
        XCTAssertEqual(store.accessToken(), "tok_abc")

        store.clear()
        XCTAssertNil(store.credential())
        XCTAssertNil(store.accessToken())

        // Unpairing a Mac that was never paired is not an error.
        store.clear()
        XCTAssertNil(store.credential())
    }

    // MARK: - Empty is absent, not a malformed request

    func testStoredEmptyOrBlankReadsAsAbsent() throws {
        let backend = InMemorySecretBackend()
        let store = DeviceCredentialStore(backend: backend)

        try backend.set("", account: DeviceCredentialStore.credentialAccount)
        XCTAssertNil(store.credential(), "an empty credential would build `Authorization: Bearer `")

        try backend.set("   \n", account: DeviceCredentialStore.credentialAccount)
        XCTAssertNil(store.credential())
    }
}
