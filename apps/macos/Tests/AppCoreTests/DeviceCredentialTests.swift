import XCTest
@testable import AppCore

/// The one reader the three seams take, and the one place a 401 is remembered.
final class DeviceCredentialTests: XCTestCase {

    /// A reference counter: `makeToken` is `@Sendable`, so a captured `var` will
    /// not compile.
    private final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        private var value = 0
        var count: Int { lock.withLock { value } }
        func next() -> Int { lock.withLock { value += 1; return value } }
    }

    private func make(
        seedCredential: String? = nil,
        token: @escaping @Sendable () -> String = { "tok_minted" }
    ) throws -> (DeviceCredential, InMemorySecretBackend) {
        let backend = InMemorySecretBackend()
        let store = DeviceCredentialStore(backend: backend)
        if let seedCredential { try store.write(credential: seedCredential) }
        return (DeviceCredential(store: store, makeToken: token), backend)
    }

    // MARK: - Absent

    func testAbsentIsNilAndIsNotAnError() throws {
        let (credential, _) = try make()
        XCTAssertEqual(credential.state, .absent)
        XCTAssertNil(credential.current)
        XCTAssertFalse(credential.isRejected)
    }

    func testPresentReadsBack() throws {
        let (credential, _) = try make(seedCredential: "dev_0123456789")
        XCTAssertEqual(credential.state, .present("dev_0123456789"))
        XCTAssertEqual(credential.current, "dev_0123456789")
    }

    // MARK: - A7 · rejection

    func testRejectionMakesItUnusableWithoutDeletingIt() throws {
        let (credential, backend) = try make(seedCredential: "dev_0123456789")

        credential.reject()

        XCTAssertEqual(credential.state, .rejected)
        XCTAssertNil(credential.current, "a rejected credential is not one to build a request with")
        XCTAssertTrue(credential.isRejected)
        // The bytes survive. A deployment answering 401 through a bad minute must
        // not log this Mac out permanently — re-pairing needs somebody present to
        // read a code aloud.
        XCTAssertEqual(
            try backend.get(account: DeviceCredentialStore.credentialAccount),
            "dev_0123456789"
        )
    }

    func testRejectionIsIdempotent() throws {
        let (credential, _) = try make(seedCredential: "dev_abc")
        credential.reject()
        credential.reject()
        XCTAssertEqual(credential.state, .rejected)
    }

    /// One sentence, in one place, so a row and a reporter cannot come to say
    /// different things about the same verdict.
    func testTheRejectionSentenceIsWrittenOnce() {
        XCTAssertEqual(
            DeviceCredential.rejectedMessage,
            "The fleet rejected this Mac's credential."
        )
    }

    // MARK: - A8 · unpair

    func testClearRemovesItAndResetsTheLatch() throws {
        let (credential, backend) = try make(seedCredential: "dev_abc")
        _ = credential.accessToken()
        credential.reject()

        credential.clear()

        XCTAssertEqual(credential.state, .absent)
        XCTAssertFalse(credential.isRejected)
        XCTAssertNil(try backend.get(account: DeviceCredentialStore.credentialAccount))
        XCTAssertNil(try backend.get(account: DeviceCredentialStore.accessTokenAccount))
    }

    func testAdoptingANewCredentialClearsAStandingRejection() throws {
        let (credential, _) = try make(seedCredential: "dev_old")
        credential.reject()

        try credential.adopt("dev_new")

        XCTAssertEqual(credential.state, .present("dev_new"))
        XCTAssertFalse(
            credential.isRejected,
            "carrying the old verdict forward would make a successful re-pair look like a failure"
        )
    }

    // MARK: - A11 · the agent access token

    func testTheTokenIsMintedOnceAndIsStable() throws {
        let mints = Counter()
        let (credential, backend) = try make(token: { "tok_\(mints.next())" })

        let first = credential.accessToken()
        let second = credential.accessToken()

        XCTAssertEqual(first, "tok_1")
        XCTAssertEqual(second, "tok_1", "a token that changed per read would invalidate a pasted config")
        XCTAssertEqual(mints.count, 1)
        XCTAssertEqual(try backend.get(account: DeviceCredentialStore.accessTokenAccount), "tok_1")
    }

    func testTheTokenDoesNotNeedACredential() throws {
        let (credential, _) = try make()
        XCTAssertEqual(credential.state, .absent)
        XCTAssertFalse(credential.accessToken().isEmpty, "a different secret with a different audience")
    }

    func testRandomTokensAreLongAndDistinct() {
        let tokens = (0..<64).map { _ in DeviceCredential.randomToken() }
        XCTAssertEqual(Set(tokens).count, 64)
        // 32 bytes, base64url unpadded.
        for token in tokens {
            XCTAssertEqual(token.count, 43)
            XCTAssertFalse(token.contains("+"))
            XCTAssertFalse(token.contains("/"))
            XCTAssertFalse(token.contains("="))
        }
    }
}

/// Seam 3: the vault row states the position instead of offering a deposit
/// nothing can make.
///
/// The Mac records a deposit as an intent and the cloud half performs it **as
/// this device**, so a Mac that cannot authenticate cannot deposit. Offering a
/// control whose only outcome is a refusal is worse than not offering it — the
/// same judgement `AccountRow` makes about `ownedElsewhere`.
final class VaultDepositRefusalTests: XCTestCase {

    func testAPairedMacIsNotRefused() {
        XCTAssertNil(VaultDisclosure.depositRefusal(credential: .present("dev_abc")))
    }

    func testAnUnpairedMacIsRefusedAndToldWhatToDo() {
        let refusal = VaultDisclosure.depositRefusal(credential: .absent)
        XCTAssertEqual(refusal, VaultDisclosure.unpairedReason)
        XCTAssertTrue(refusal?.contains("Pair it first") ?? false)
    }

    func testARejectedCredentialGetsItsOwnSentence() {
        let refusal = VaultDisclosure.depositRefusal(credential: .rejected)
        XCTAssertEqual(refusal, VaultDisclosure.rejectedCredentialReason)
        XCTAssertNotEqual(refusal, VaultDisclosure.unpairedReason)
    }

    /// The deployment's refusal wins: pairing this Mac would not give a
    /// deployment a vault key, so leading with the pairing sentence would send
    /// somebody to fix the one thing that changes nothing.
    func testTheDeploymentsRefusalWinsWhenBothApply() {
        XCTAssertEqual(
            VaultDisclosure.depositRefusal(
                deployment: VaultDisclosure.unconfiguredReason,
                credential: VaultDisclosure.unpairedReason
            ),
            VaultDisclosure.unconfiguredReason
        )
        XCTAssertEqual(
            VaultDisclosure.depositRefusal(deployment: nil, credential: VaultDisclosure.unpairedReason),
            VaultDisclosure.unpairedReason
        )
        XCTAssertNil(VaultDisclosure.depositRefusal(deployment: nil, credential: nil))
    }

    /// These two sentences are this Mac's, not the server's. The four pinned
    /// disclosure claims are the server's and `VaultDisclosureTests` holds them to
    /// the contract fixture; adding a local sentence must not join that pin.
    func testTheLocalSentencesAreNotPartOfTheServerEnforcedDisclosure() {
        for entry in VaultDisclosure.all {
            XCTAssertNotEqual(entry.detail, VaultDisclosure.unpairedReason)
            XCTAssertNotEqual(entry.detail, VaultDisclosure.rejectedCredentialReason)
        }
    }
}
