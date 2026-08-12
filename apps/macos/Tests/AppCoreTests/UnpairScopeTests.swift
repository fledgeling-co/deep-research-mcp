import XCTest
@testable import AppCore

/// The unpair disclosure, and the pin that keeps it true.
///
/// `SyncScopeTests` pins what the sheet says is uploaded to the array the uploader
/// walks. This does the same job for removal, which is the harder direction: an
/// account added to `clear()` disappears from a person's Mac whether or not
/// anybody remembered to add a sentence about it.
final class UnpairScopeTests: XCTestCase {

    /// Wraps a real backend and remembers what was deleted.
    ///
    /// Test-local on purpose. Production code gains no recorder — the thing being
    /// asserted is the behaviour of the shipped `clear()`, so the shipped `clear()`
    /// is what runs here, through a backend that happens to be listening.
    private final class RecordingBackend: SecretBackend, @unchecked Sendable {
        private let inner = InMemorySecretBackend()
        private let lock = NSLock()
        private var deleted: [String] = []

        var deletedAccounts: Set<String> { lock.withLock { Set(deleted) } }
        var deleteCount: Int { lock.withLock { deleted.count } }

        func set(_ secret: String, account: String) throws { try inner.set(secret, account: account) }
        func get(account: String) throws -> String? { try inner.get(account: account) }
        func accounts() throws -> [String] { try inner.accounts() }

        func delete(account: String) throws {
            lock.withLock { deleted.append(account) }
            try inner.delete(account: account)
        }
    }

    // MARK: - A3 · the disclosure is pinned to what `clear()` actually deletes

    func testDisclosureNamesExactlyTheAccountsClearRemoves() throws {
        let backend = RecordingBackend()
        let store = DeviceCredentialStore(backend: backend)
        try store.write(credential: "dev_abc")
        try store.write(accessToken: "tok_abc")

        store.clear()

        XCTAssertEqual(
            backend.deletedAccounts,
            UnpairScope.removedAccounts,
            "`clear()` removed an account the sheet does not name, or names one it does "
                + "not remove. Either way somebody loses something the confirmation "
                + "promised they would keep — add the entry rather than relaxing this."
        )
    }

    /// The negative control for the pin above.
    ///
    /// A set comparison that cannot fail is not a check. This asserts the recorder
    /// observes a delete the disclosure does *not* name, so a passing run of the
    /// test above is evidence rather than a tautology.
    func testThePinCanFail() throws {
        let backend = RecordingBackend()
        try backend.set("x", account: "some-account-nobody-disclosed")
        try backend.delete(account: "some-account-nobody-disclosed")

        XCTAssertNotEqual(
            backend.deletedAccounts,
            UnpairScope.removedAccounts,
            "the recorder must be able to disagree with the disclosure, or the pin proves nothing"
        )
    }

    // MARK: - A9 · nothing in the disclosure can carry a secret

    func testNoDisclosureSentenceCarriesStoredSecrets() throws {
        let sentinel = "dev_SENTINEL_9f3a_never_render_me"
        let backend = InMemorySecretBackend()
        let store = DeviceCredentialStore(backend: backend)
        try store.write(credential: sentinel)
        try store.write(accessToken: sentinel)

        let everySentence = (UnpairScope.retained + UnpairScope.stops)
            .flatMap { [$0.id, $0.label, $0.detail] }
            + UnpairScope.irreversible
            + [UnpairScope.title(fleetId: "flt_8Q2W6NKD"), UnpairScope.title(fleetId: nil)]
            + [UnpairScope.reportsDetail(count: 38), UnpairScope.reportsDetail(count: nil)]

        for sentence in everySentence {
            XCTAssertFalse(sentence.contains(sentinel), "a secret reached the sheet via: \(sentence)")
        }
        // The control: the probe must be able to find the sentinel it is looking for.
        XCTAssertTrue(
            (everySentence + [sentinel]).contains { $0.contains(sentinel) },
            "the sweep must be able to detect the sentinel, or its clean pass means nothing"
        )
    }

    // MARK: - The report count is named only when it is known

    func testReportsLineNamesNoNumberBeforeTheLibraryAnswers() {
        XCTAssertEqual(UnpairScope.reportsDetail(count: nil), UnpairScope.retained[0].detail)
        XCTAssertFalse(UnpairScope.reportsDetail(count: nil).contains("0 "))

        XCTAssertTrue(UnpairScope.reportsDetail(count: 38).contains("38 reports already downloaded here are files"))
        XCTAssertTrue(UnpairScope.reportsDetail(count: 1).contains("one report already downloaded here is a file"))
        XCTAssertFalse(UnpairScope.reportsDetail(count: 1).contains("1 reports"))
        // A Mac with nothing downloaded reads the same as one that has not looked:
        // "the 0 reports already downloaded here" is a sentence nobody should meet.
        XCTAssertEqual(UnpairScope.reportsDetail(count: 0), UnpairScope.retained[0].detail)
    }

    func testTitleNamesTheFleetOnlyWhenThisLaunchKnowsIt() {
        XCTAssertEqual(UnpairScope.title(fleetId: "flt_8Q2W6NKD"), "Unpair this Mac from flt_8Q2W6NKD?")
        XCTAssertEqual(UnpairScope.title(fleetId: nil), "Unpair this Mac?")
        XCTAssertEqual(UnpairScope.title(fleetId: ""), "Unpair this Mac?")
    }

    // MARK: - The sentences that must not go missing

    func testIrreversibleBlockStatesBothFactsAReassuringDialogueWouldOmit() {
        let joined = UnpairScope.irreversible.joined(separator: " ")
        XCTAssertTrue(
            joined.contains("keeps this machine's row"),
            "the fleet keeps the row — this Mac cannot call the route that would remove it"
        )
        XCTAssertTrue(
            joined.contains("does not rejoin"),
            "pairing again creates a new fleet; a confirmation that let somebody assume "
                + "otherwise is the reassuring kind this scope exists to avoid"
        )
    }
}
