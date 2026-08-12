import XCTest
@testable import AppCore
@testable import DossierRunLifecycle

/// The decision half: every guard, and one sentence per refusal.
final class PairingCoordinatorTests: XCTestCase {

    private func make(
        transport: RecordingPairingTransport = RecordingPairingTransport(),
        credential: DeviceCredential = .stub(nil),
        state: PairingState = PairingState(),
        endpoint: String = "https://app.dossier.fledgeling.app",
        name: String = "Studio Mac"
    ) -> (PairingCoordinator, RecordingPairingTransport, DeviceCredential, PairingState) {
        let coordinator = PairingCoordinator(
            transport: transport,
            credential: credential,
            state: state,
            endpoint: { endpoint },
            installationId: { "install-abcdefgh" },
            machineName: { name }
        )
        return (coordinator, transport, credential, state)
    }

    // MARK: - A1: the happy path

    func testItIssuesThenRedeemsAndStoresTheCredential() {
        let (coordinator, transport, credential, state) = make()
        transport.redeemOutcome = .paired(fleetId: "flt_9", credential: "cred_9")

        XCTAssertEqual(coordinator.start(), .started)

        XCTAssertEqual(transport.issueCount, 1)
        XCTAssertEqual(transport.redeemedRequests.count, 1)
        XCTAssertEqual(credential.current, "cred_9", "the credential goes through the store that already exists")
        XCTAssertEqual(state.current, .idle,
                       "success is the credential's to report — a second flag saying `paired` could disagree with it")
    }

    func testItRedeemsTheCodeItWasJustIssued() {
        let (coordinator, transport, _, _) = make()
        transport.issueOutcome = .issued(
            IssuedPairingCode(fleetId: "flt_1", codeId: "c1", code: "R4T8HN67B", issuedAt: 10, expiresAt: 20)
        )
        coordinator.start()
        XCTAssertEqual(transport.redeemedRequests.first?.code, "R4T8HN67B")
        XCTAssertEqual(transport.redeemedRequests.first?.kind, "mac")
        XCTAssertEqual(transport.redeemedRequests.first?.name, "Studio Mac")
    }

    // MARK: - A3/A4: the re-pairing guard

    func testAPairedMacWillNotPairAgain() {
        let (coordinator, transport, credential, _) = make(credential: .stub("cred_existing"))

        XCTAssertEqual(coordinator.start(), .alreadyPaired)

        XCTAssertEqual(transport.issueCount, 0, "no code is issued, so no second fleet is created")
        XCTAssertEqual(credential.current, "cred_existing", "and the credential it already had is untouched")
    }

    func testAMacWhoseCredentialWasREJECTEDAlsoWillNotPairAgain() {
        let credential = DeviceCredential.stub("cred_existing")
        credential.reject()
        let (coordinator, transport, _, _) = make(credential: credential)

        XCTAssertEqual(coordinator.start(), .alreadyPaired,
                       "a rejection is a latch that clears on relaunch, and a revoked credential is byte-identical to a live one — treating rejected as unpaired would let one transient 401 orphan a fleet")
        XCTAssertEqual(transport.issueCount, 0)
    }

    func testTheGuardReadsStoredBytesNotTheStateEnum() {
        let credential = DeviceCredential.stub("cred_existing")
        credential.reject()
        XCTAssertNil(credential.current, "`current` answers nil for rejected — which is why the guard cannot use it")
        XCTAssertTrue(credential.hasStoredCredential, "but the bytes are still there, and they are what the guard asks about")
    }

    // MARK: - A5: single flight

    func testTwoConcurrentRequestsProduceOneFleet() {
        let transport = RecordingPairingTransport()
        transport.stalls = true // the first issue never answers
        let (coordinator, _, _, _) = make(transport: transport)

        XCTAssertEqual(coordinator.start(), .started)
        XCTAssertEqual(coordinator.start(), .alreadyPairing)

        XCTAssertEqual(transport.issueCount, 1,
                       "the stored-credential guard is EMPTY while the first is in flight; without the latch both calls create a fleet")
    }

    func testASecondRequestWhileOneIsInFlightDoesNotOverwriteThePhase() {
        let transport = RecordingPairingTransport()
        transport.stalls = true
        let (coordinator, _, _, state) = make(transport: transport)

        coordinator.start()
        coordinator.start()

        XCTAssertEqual(state.current, .pairing(.issuing),
                       "the person asked twice and one is happening — a refusal here would be a lie about the attempt still running")
    }

    func testTheLatchClearsSoARetryIsPossible() {
        let (coordinator, transport, _, _) = make()
        transport.redeemOutcome = .refused(.expired, message: "gone")
        coordinator.start()

        XCTAssertEqual(coordinator.start(), .started,
                       "a retry offered by the panel must not be refused by a latch the person cannot see")
        XCTAssertEqual(transport.issueCount, 2)
    }

    /// The sequential test above is the shape the router actually produces — two
    /// intents consumed in one tick, on one thread. This one exercises the **lock**,
    /// which the sequential test never touches: without it, the read of the store and
    /// the claim of the flag are two steps, and eight threads land in the gap.
    func testTheClaimIsAtomicUnderRealConcurrency() {
        let transport = RecordingPairingTransport()
        transport.stalls = true
        let (coordinator, _, _, _) = make(transport: transport)

        let started = NSLock()
        var startedCount = 0
        DispatchQueue.concurrentPerform(iterations: 32) { _ in
            if coordinator.start() == .started {
                started.withLock { startedCount += 1 }
            }
        }

        XCTAssertEqual(startedCount, 1, "exactly one caller may claim the pairing")
        XCTAssertEqual(transport.issueCount, 1,
                       "every extra `codes` call here would be one more fleet created and abandoned")
    }

    // MARK: - A9: the endpoint guard

    func testAJavascriptEndpointProducesNoRequestAtAll() {
        let (coordinator, transport, _, state) = make(endpoint: "javascript:alert(1)")

        guard case .refused = coordinator.start() else { return XCTFail("expected a refusal") }
        XCTAssertEqual(transport.issueCount, 0, "not a refused request — no request")
        guard case .refused = state.current else { return XCTFail("and the person is told why") }
    }

    func testAFileEndpointProducesNoRequestAtAll() {
        let (coordinator, transport, _, _) = make(endpoint: "file:///etc/passwd")
        guard case .refused = coordinator.start() else { return XCTFail("expected a refusal") }
        XCTAssertEqual(transport.issueCount, 0)
    }

    func testAnEmptyEndpointProducesNoRequestAtAll() {
        let (coordinator, transport, _, _) = make(endpoint: "   ")
        guard case .refused = coordinator.start() else { return XCTFail("expected a refusal") }
        XCTAssertEqual(transport.issueCount, 0)
    }

    // MARK: - A6: one sentence per refusal, and nothing stored

    func testEveryRefusalReasonYieldsItsOwnSentence() {
        let reasons: [RedeemRefusal] = [.malformed, .lockedOut, .unknown, .expired, .spent]
        let sentences = reasons.map { PairingCoordinator.sentence(for: $0, serverMessage: "") }

        XCTAssertEqual(Set(sentences).count, reasons.count,
                       "a shared sentence would flatten reasons a person needs to tell apart")
        for sentence in sentences {
            XCTAssertFalse(sentence.isEmpty)
            XCTAssertTrue(sentence.hasSuffix(".") || sentence.hasSuffix("!"),
                          "these are rendered to a person, not logged")
        }
    }

    func testTheServersOwnMessageIsPreferredWhenItHasOne() {
        XCTAssertEqual(
            PairingCoordinator.sentence(for: .expired, serverMessage: "That code expired at 14:26"),
            "That code expired at 14:26",
            "the fleet can say things this side cannot know — when it expired, how many attempts remain"
        )
    }

    func testABlankServerMessageFallsBackRatherThanRenderingNothing() {
        XCTAssertFalse(
            PairingCoordinator.sentence(for: .spent, serverMessage: "   ").isEmpty,
            "whitespace is not a sentence, and an empty refusal is the failure A6 exists to prevent"
        )
    }

    func testARefusalStoresNothing() {
        let refusing = RecordingPairingTransport()
        refusing.redeemOutcome = .refused(.expired, message: "That code expired at 14:26")
        let (coordinator, _, credential, state) = make(transport: refusing)

        coordinator.start()

        XCTAssertNil(credential.current, "nothing is stored, so pressing Pair again starts cleanly")
        XCTAssertFalse(credential.hasStoredCredential)
        XCTAssertEqual(state.current, .refused("That code expired at 14:26"))
    }

    func testAFailureToIssueNeverReachesRedeem() {
        let transport = RecordingPairingTransport()
        transport.issueOutcome = .failed("This Mac could not reach the fleet.")
        let (coordinator, _, credential, state) = make(transport: transport)

        coordinator.start()

        XCTAssertTrue(transport.redeemedRequests.isEmpty)
        XCTAssertFalse(credential.hasStoredCredential)
        XCTAssertEqual(state.current, .refused("This Mac could not reach the fleet."))
    }

    // MARK: - The device name

    func testAnUnnamedMacSendsTheProductsOwnDefault() {
        XCTAssertEqual(PairingCoordinator.deviceName("   "), "This Mac",
                       "the contract takes 1-60 characters; an empty name is a 400")
    }

    func testALongNameIsFittedToTheContract() {
        let long = String(repeating: "M", count: 200)
        let fitted = PairingCoordinator.deviceName(long)
        XCTAssertEqual(fitted.count, PairingCoordinator.maximumDeviceNameLength)
    }

    func testANameIsTrimmedRatherThanSentWithItsWhitespace() {
        XCTAssertEqual(PairingCoordinator.deviceName("  Studio Mac \n"), "Studio Mac")
    }
}
