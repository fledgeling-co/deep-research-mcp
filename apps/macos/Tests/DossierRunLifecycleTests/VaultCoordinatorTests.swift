import XCTest
@testable import AppCore
@testable import DossierRunLifecycle

/// The coordinator: every guard, and what each failure says.
///
/// `PairingCoordinatorTests` is the sibling and the shape is deliberately the
/// same — the interesting assertions are about what did **not** happen, so the
/// recording transport is what makes "nothing was sent" a fact rather than an
/// absence of evidence.
final class VaultCoordinatorTests: XCTestCase {

    private static let liveCredential = "dev_live_credential"

    // MARK: - Fixtures

    private func board(
        provider: String = "gemini",
        state: String = "held",
        lastReleasedAt: Int? = nil,
        acceptingDeposits: Bool = true
    ) -> Data {
        var entry: [String: Any] = [
            "provider": provider,
            "state": state,
            "maskedKey": "AIza••••••••••••3f2a",
            "depositedAt": 1_000,
            "revokedAt": NSNull(),
            "revokedReason": NSNull(),
            "lastReleasedAt": lastReleasedAt as Any? ?? NSNull(),
            "lastReleasedRunId": NSNull(),
            "releaseCount": 0,
        ]
        if lastReleasedAt == nil { entry["lastReleasedAt"] = NSNull() }
        let body: [String: Any] = [
            "entries": [entry],
            "acceptingDeposits": acceptingDeposits,
            "unavailableReason": NSNull(),
            "now": 2_000,
        ]
        return try! JSONSerialization.data(withJSONObject: body)
    }

    private func keys(_ pairs: [String: String]) -> ProviderKeyStore {
        let backend = InMemorySecretBackend()
        for (account, secret) in pairs { try? backend.set(secret, account: account) }
        return ProviderKeyStore(backend: backend)
    }

    private func make(
        transport: RecordingVaultTransport = RecordingVaultTransport(),
        credential: DeviceCredential? = nil,
        keys store: ProviderKeyStore? = nil,
        endpoint: String = "https://app.dossier.fledgeling.app"
    ) -> (VaultCoordinator, RecordingVaultTransport, DeviceCredential) {
        let cred = credential ?? .stub(Self.liveCredential)
        let coordinator = VaultCoordinator(
            transport: transport,
            credential: cred,
            keys: store ?? keys(["gemini": "AIzaREALKEY0123456789"]),
            endpoint: { endpoint }
        )
        return (coordinator, transport, cred)
    }

    // MARK: - A1 · the two writes actually happen

    func testADepositSendsTheKeyThisMacHoldsAndTheDisclosureVersion() {
        let (coordinator, transport, _) = make()

        XCTAssertEqual(coordinator.deposit(provider: "gemini"), .started)

        XCTAssertEqual(transport.deposits.count, 1)
        let call = try! XCTUnwrap(transport.deposits.first)
        XCTAssertEqual(call.provider, "gemini")
        XCTAssertEqual(call.key, "AIzaREALKEY0123456789",
                       "the key that went must be the one in this Mac's Keychain")
        XCTAssertEqual(call.disclosureVersion, VaultDisclosure.version,
                       "the server refuses a stale version, so the sheet's version is what must travel")
        XCTAssertEqual(call.credential, Self.liveCredential)
    }

    func testARevokeNamesTheProviderAndSendsNoInventedReason() {
        let (coordinator, transport, _) = make()

        XCTAssertEqual(coordinator.revoke(provider: "gemini"), .started)

        XCTAssertEqual(transport.revocations.count, 1)
        XCTAssertNil(transport.revocations.first?.reason,
                     "the sheet collects no reason; a machine-written one would put a sentence nobody typed into a record a person reads back")
        XCTAssertTrue(transport.keys.isEmpty, "a revoke has no business carrying key material")
    }

    // MARK: - A4 · the board gets a writer

    func testTheBoardIsPopulatedFromWhatTheServerSaid() {
        let (coordinator, transport, _) = make()
        transport.defaultOutcome = .ok(try! VaultBoard.decode(board(lastReleasedAt: 1_000), now: 7_201_000))

        coordinator.refresh()

        let entries = coordinator.latest.entries
        XCTAssertEqual(entries.count, 1)
        XCTAssertEqual(entries.first?.id, "gemini")
        XCTAssertEqual(entries.first?.provider, "Google Gemini", "the display label, not the wire id")
        XCTAssertEqual(entries.first?.state, .held)
        XCTAssertEqual(entries.first?.detail, "Held for cloud runs · last used 2 hours ago",
                       "the mock's own sentence")
        XCTAssertEqual(coordinator.latest.acceptingDeposits, true)
    }

    func testAnUnrecognisedStateIsStatedRatherThanGuessedAt() throws {
        let decoded = try VaultBoard.decode(board(state: "quarantined"), now: 2_000)
        XCTAssertEqual(decoded.entries.first?.state, .unrecognised)
        XCTAssertEqual(decoded.entries.first?.detail,
                       "This Mac does not recognise what the server said about this key")
    }

    // MARK: - A5 · `unreported` is never overwritten with a guess

    func testAMacWithNoCredentialKeepsAnUnreportedBoardRatherThanClaimingAbsence() {
        let (coordinator, transport, _) = make(credential: .stub(nil))

        coordinator.refresh()

        XCTAssertTrue(transport.calls.isEmpty, "nothing to authenticate with, so nothing was asked")
        XCTAssertEqual(coordinator.latest, .unreported,
                       "an empty board would render as 'Not deposited', which claims something nobody checked")
    }

    func testAMalformedEndpointLeavesTheBoardUnreported() {
        let (coordinator, transport, _) = make(endpoint: "javascript:alert(1)")
        coordinator.refresh()
        XCTAssertTrue(transport.statusReads.isEmpty)
        XCTAssertEqual(coordinator.latest, .unreported)
    }

    func testAFailedReadLeavesTheLASTKnownBoardStanding() {
        let (coordinator, transport, _) = make()
        transport.defaultOutcome = .ok(try! VaultBoard.decode(board(), now: 2_000))
        coordinator.refresh()
        XCTAssertEqual(coordinator.latest.entries.count, 1)

        transport.defaultOutcome = .failed("the network went away")
        coordinator.refresh()

        XCTAssertEqual(coordinator.latest.entries.count, 1,
                       "offline is this product's free tier; a dead network must not blank what this Mac knew")
        XCTAssertTrue(coordinator.drainNotices().isEmpty,
                      "nobody asked for this read, so its failure is not a refusal to report")
    }

    // MARK: - A6 · a bad endpoint yields no request at all

    func testAMalformedEndpointSendsNothingAndSaysSo() {
        let (coordinator, transport, _) = make(endpoint: "file:///etc/passwd")

        let outcome = coordinator.deposit(provider: "gemini")

        XCTAssertTrue(transport.calls.isEmpty, "no request may be built from an address like that")
        guard case let .refused(sentence) = outcome else { return XCTFail("expected a refusal") }
        XCTAssertTrue(sentence.contains("Settings"), "the sentence has to name where to fix it")
    }

    // MARK: - A7 · every failure is a distinct sentence, none dropped

    func testEveryTransportOutcomeYieldsADistinctActionableSentence() {
        let outcomes: [(String, VaultOutcome)] = [
            ("refused", .refused(VaultDisclosure.unconfiguredReason)),
            ("not found", .notFound("The server does not hold a key for that provider.")),
            ("failed", .failed("The vault did not answer in time. Nothing was changed.")),
        ]

        var sentences: [String] = []
        for (name, outcome) in outcomes {
            let (coordinator, transport, _) = make()
            transport.defaultOutcome = outcome
            coordinator.deposit(provider: "gemini")
            let notices = coordinator.drainNotices()
            XCTAssertEqual(notices.count, 1, "\(name): a failure nobody is told about is a failure that was dropped")
            sentences.append(notices[0])
        }
        XCTAssertEqual(Set(sentences).count, sentences.count,
                       "two failures that read identically are one a person cannot act on")
    }

    func testADepositWithNoKeyOnThisMacIsRefusedBeforeAnythingIsSent() {
        let (coordinator, transport, _) = make(keys: keys([:]))

        let outcome = coordinator.deposit(provider: "gemini")

        XCTAssertTrue(transport.calls.isEmpty)
        guard case let .refused(sentence) = outcome else { return XCTFail("expected a refusal") }
        XCTAssertTrue(sentence.contains("Keys"), "it must name where a key is added")
    }

    func testAnUnknownProviderIsRefusedOnThisSideToo() {
        let (coordinator, transport, _) = make()
        let outcome = coordinator.deposit(provider: "not-a-provider")
        XCTAssertTrue(transport.calls.isEmpty)
        guard case .refused = outcome else { return XCTFail("expected a refusal") }
    }

    func testASynchronousRefusalIsNotAlsoPostedAsANotice() {
        let (coordinator, _, _) = make(keys: keys([:]))
        coordinator.deposit(provider: "gemini")
        XCTAssertTrue(coordinator.drainNotices().isEmpty,
                      "IntentRouter returns this one as .refusedVault and TickReport.refusals carries it; two producers for one fact would be deduplicated by HostNotices and so invisible rather than absent")
    }

    // MARK: - A8 · one latch, not two

    func testA401RejectsTheCredentialThroughTheSharedLatch() {
        let (coordinator, transport, credential) = make()
        transport.defaultOutcome = .unauthorised

        coordinator.deposit(provider: "gemini")

        XCTAssertTrue(credential.isRejected,
                      "the vault and the progress reporter must not disagree about whether this Mac is paired")
        XCTAssertEqual(coordinator.drainNotices(), [DeviceCredential.rejectedMessage])
    }

    func testARejectedCredentialStopsEverythingBeforeItIsSent() {
        let credential = DeviceCredential.stub(Self.liveCredential)
        credential.reject()
        let (coordinator, transport, _) = make(credential: credential)

        coordinator.deposit(provider: "gemini")
        coordinator.revoke(provider: "gemini")
        coordinator.refresh()

        XCTAssertTrue(transport.calls.isEmpty,
                      "retrying a rejected credential every five seconds is a client attacking its own server")
    }

    // MARK: - A9 · nothing waits

    func testAStallingTransportLeavesTheCoordinatorAndTheRowInFlight() {
        let (coordinator, transport, _) = make()
        transport.stalls = true

        XCTAssertEqual(coordinator.deposit(provider: "gemini"), .started,
                       "the call returns immediately; a hung upstream costs a socket, never a tick")
        XCTAssertEqual(coordinator.latest.pending, ["gemini"],
                       "the row shows a working state rather than appearing to have ignored the press")
    }

    func testASecondCallForTheSameProviderIsRefusedWhileTheFirstIsInFlight() {
        let (coordinator, transport, _) = make()
        transport.stalls = true

        XCTAssertEqual(coordinator.deposit(provider: "gemini"), .started)
        guard case .refused = coordinator.deposit(provider: "gemini") else {
            return XCTFail("a double press must not produce two deposits")
        }
        XCTAssertEqual(transport.deposits.count, 1)
    }

    func testTwoDifferentProvidersMayBeInFlightTogether() {
        let (coordinator, transport, _) = make(
            keys: keys(["gemini": "AIzaKEY0123456789", "openai": "sk-proj-KEY0123456789"])
        )
        transport.stalls = true

        XCTAssertEqual(coordinator.deposit(provider: "gemini"), .started)
        XCTAssertEqual(coordinator.deposit(provider: "openai"), .started)
        XCTAssertEqual(coordinator.latest.pending, ["gemini", "openai"])
    }

    func testAReadAlreadyInFlightIsNotRepeatedOnTheNextTick() {
        let (coordinator, transport, _) = make()
        transport.stalls = true

        coordinator.refresh()
        coordinator.refresh()
        coordinator.refresh()

        XCTAssertEqual(transport.statusReads.count, 1,
                       "the tick runs twelve times a minute; a slow server must not stack one request per tick")
    }

    // MARK: - Request shape

    func testTheRequestsAreTheThreeRoutesTheServerActuallyExposes() throws {
        let endpoint = try XCTUnwrap(URL(string: "https://app.dossier.fledgeling.app"))

        let get = try XCTUnwrap(CloudVaultTransport.request(
            method: "GET", provider: nil, body: nil, endpoint: endpoint, credential: "c"
        ))
        XCTAssertEqual(get.url?.path, "/v1/vault")
        XCTAssertEqual(get.value(forHTTPHeaderField: "Authorization"), "Bearer c")

        let put = try XCTUnwrap(CloudVaultTransport.request(
            method: "PUT", provider: "gemini", body: Data("{}".utf8), endpoint: endpoint, credential: "c"
        ))
        XCTAssertEqual(put.url?.path, "/v1/vault/gemini")
        XCTAssertEqual(put.httpMethod, "PUT")
    }

    /// A self-hosted deployment served under a path prefix keeps it. `APPS-00`
    /// makes bring-your-own endpoint a first-class path rather than a debug
    /// affordance, and `URL(string:relativeTo:)` would delete the prefix.
    func testASelfHostedPrefixSurvives() throws {
        let endpoint = try XCTUnwrap(URL(string: "https://example.test/api"))
        let request = try XCTUnwrap(CloudVaultTransport.request(
            method: "PUT", provider: "gemini", body: nil, endpoint: endpoint, credential: "c"
        ))
        XCTAssertEqual(request.url?.path, "/api/v1/vault/gemini")
    }

    /// A provider id is one path SEGMENT. `RoutePath` records why: encoding one
    /// with `.urlPathAllowed` leaves a `../` free to rewrite the route.
    func testAProviderIdCannotRewriteTheRoute() throws {
        let endpoint = try XCTUnwrap(URL(string: "https://example.test"))
        let request = try XCTUnwrap(CloudVaultTransport.request(
            method: "DELETE", provider: "../devices/me", body: nil, endpoint: endpoint, credential: "c"
        ))
        let path = try XCTUnwrap(request.url?.absoluteString)
        XCTAssertFalse(path.contains("/devices/me"), "the id escaped its segment")
    }

    func testTheStatusCodesThatMeanDifferentThingsAreMappedApart() {
        XCTAssertEqual(CloudVaultTransport.outcome(status: 401, body: nil, now: 0), .unauthorised)
        XCTAssertEqual(CloudVaultTransport.outcome(status: 403, body: nil, now: 0), .unauthorised)
        if case .notFound = CloudVaultTransport.outcome(status: 404, body: nil, now: 0) {} else {
            XCTFail("404 is its own answer")
        }
        // 409 rather than a 200 carrying a refusal, deliberately: VaultController
        // says a client that treated it as a normal response would show a key as
        // deposited.
        if case .refused = CloudVaultTransport.outcome(status: 409, body: nil, now: 0) {} else {
            XCTFail("409 is a refusal to perform the request at all")
        }
        if case .failed = CloudVaultTransport.outcome(status: 500, body: nil, now: 0) {} else {
            XCTFail("everything else is a bad minute")
        }
    }

    func testA200WhoseBodyCannotBeReadIsAFailureRatherThanAnEmptyBoard() {
        let outcome = CloudVaultTransport.outcome(status: 200, body: Data("not json".utf8), now: 0)
        guard case .failed = outcome else {
            return XCTFail("an unreadable answer must not become an empty board that reads as 'no keys deposited'")
        }
    }
}
