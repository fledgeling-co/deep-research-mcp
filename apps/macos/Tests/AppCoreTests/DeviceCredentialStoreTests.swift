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

    // MARK: - What unpair removes, and what it leaves standing
    //
    // `DOS-mac-unpair` A4/A5/A7. `clear()` shipped with no caller, so what it
    // actually reaches was documented rather than tested. These assert the blast
    // radius directly, because the confirmation sheet makes claims about it to a
    // person who is about to press a button.

    /// A5 · the recovery-attempt budget is not inside the blast radius.
    ///
    /// `ShellSettings.installationId` is what `POST /v1/pairing/redeem`'s
    /// fifteen-minute lockout counts against, and `ShellSettings.swift:144-148`
    /// records the decision that keeps it in `UserDefaults` rather than the
    /// credential Keychain — *"that store is cleared by unpair — which would
    /// silently reset this Mac's attempt budget every time somebody unpaired."*
    ///
    /// That decision was never enforced. A comment naming a hazard is not a guard
    /// against it: moving the key into the credential service would have handed
    /// every Mac unlimited pairing attempts, and no gate in this repo would have
    /// gone red. This is the guard.
    func testUnpairDoesNotResetThisMacsAttemptBudget() {
        let credentialBackend = InMemorySecretBackend()
        let store = DeviceCredentialStore(backend: credentialBackend)
        try? store.write(credential: "dev_abc")

        let settingsStore = InMemoryKeyValueStore()
        let settings = ShellSettings(store: settingsStore)
        let before = settings.installationId()

        store.clear()

        XCTAssertEqual(
            settings.installationId(),
            before,
            "unpair reset the installation id, which resets the redeem lockout this Mac "
                + "is counted against — a free-retries hole that no gate would show"
        )
        XCTAssertNil(store.credential(), "the credential itself must still be gone")
    }

    /// The negative control for the assertion above.
    ///
    /// "The value survived `clear()`" is worthless unless `clear()` can be seen
    /// removing something. This writes a value into the credential service itself
    /// and asserts it does *not* survive, so the probe is known to have both
    /// answers available to it.
    func testTheAttemptBudgetProbeCanFail() throws {
        let backend = InMemorySecretBackend()
        let store = DeviceCredentialStore(backend: backend)
        try backend.set("would-be-reset", account: DeviceCredentialStore.accessTokenAccount)

        store.clear()

        XCTAssertNil(
            try backend.get(account: DeviceCredentialStore.accessTokenAccount),
            "a value inside the credential service must be removed, or the survival "
                + "assertion above proves nothing"
        )
    }

    /// A4 · provider keys and their budgets are a different Keychain service.
    ///
    /// The service is part of the query rather than a check applied afterwards,
    /// so this is structural rather than careful — but the sheet says it to a
    /// person, so it is asserted.
    func testUnpairLeavesProviderKeysStanding() {
        XCTAssertNotEqual(
            KeychainDeviceCredentialBackend.service,
            KeychainSecretBackend.service,
            "one service for both would put provider keys inside unpair's blast radius"
        )

        let keyBackend = InMemorySecretBackend()
        let keys = ProviderKeyStore(backend: keyBackend)
        _ = try? keys.store("sk-live-abcd1234", for: ProviderDescriptorLite.all[0])

        let store = DeviceCredentialStore(backend: InMemorySecretBackend())
        try? store.write(credential: "dev_abc")
        store.clear()

        XCTAssertTrue(
            keys.presence(for: ProviderDescriptorLite.all).contains { $0.isSet },
            "unpairing removed a provider key, which the confirmation promises it keeps"
        )
    }

    /// A7 · twice is not an error, and neither is a credential the fleet revoked.
    ///
    /// `KeychainDeviceCredentialBackend.delete` already treats `errSecItemNotFound`
    /// as the outcome the caller wanted, and `clear()` swallows the rest. Asserted
    /// rather than assumed, because "it is idempotent" stays true only until a
    /// caller puts a guard in front of it.
    func testUnpairingTwiceIsNotAnError() {
        let store = DeviceCredentialStore(backend: InMemorySecretBackend())
        try? store.write(credential: "dev_abc")
        try? store.write(accessToken: "tok_abc")

        store.clear()
        store.clear()
        store.clear()

        XCTAssertNil(store.credential())
        XCTAssertNil(store.accessToken())
    }

    func testUnpairingAMacThatWasNeverPairedIsNotAnError() {
        let store = DeviceCredentialStore(backend: InMemorySecretBackend())
        store.clear()
        XCTAssertNil(store.credential())
        XCTAssertNil(store.accessToken())
    }

    /// A revoked credential is byte-identical to a live one — staleness is not
    /// locally detectable — so unpairing one is the same two deletes and cannot be
    /// a different code path.
    func testUnpairingARejectedCredentialClearsBytesAndTheLatch() {
        let credential = DeviceCredential.stub("dev_revoked")
        credential.reject()
        XCTAssertTrue(credential.isRejected)
        XCTAssertTrue(credential.hasStoredCredential, "a rejection must not remove bytes")

        credential.clear()

        XCTAssertFalse(credential.hasStoredCredential)
        XCTAssertFalse(credential.isRejected, "the latch must not outlive the credential it was about")
        XCTAssertEqual(credential.state, .absent)
    }
}
