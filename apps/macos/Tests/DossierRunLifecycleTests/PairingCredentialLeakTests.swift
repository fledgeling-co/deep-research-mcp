import XCTest
@testable import AppCore
@testable import DossierRunLifecycle

/// A7 and A8: the credential does not leave the Keychain, and the shell does not
/// grow a socket.
///
/// Every assertion here is a "does not contain" over a sentinel, and a
/// does-not-contain passes just as cheerfully when the detection is broken as when
/// the code is clean. So each group ends with a **negative control** that drives the
/// same probe over a value which genuinely carries the credential — the shape
/// `packages/app-mcp` established for the same reason.
final class PairingCredentialLeakTests: XCTestCase {

    /// Unmistakable, and shaped like nothing this code would produce by accident.
    private static let sentinel = "cred_SENTINEL_9f3a1b7c4d2e"

    private func coordinator(
        redeem: RedeemOutcome,
        issue: IssueOutcome? = nil,
        credential: DeviceCredential = .stub(nil),
        endpoint: String = "https://app.dossier.fledgeling.app",
        state: PairingState = PairingState()
    ) -> (PairingCoordinator, PairingState, DeviceCredential) {
        let transport = RecordingPairingTransport()
        if let issue { transport.issueOutcome = issue }
        transport.redeemOutcome = redeem
        let coordinator = PairingCoordinator(
            transport: transport,
            credential: credential,
            state: state,
            endpoint: { endpoint },
            installationId: { "install-abcdefgh" },
            machineName: { "Studio Mac" }
        )
        return (coordinator, state, credential)
    }

    /// Everything a person or a diagnostic could see after one attempt.
    private func observableSurface(
        outcome: IntentRouter.Outcome?,
        state: PairingState,
        credential: DeviceCredential
    ) -> String {
        let panel = PairingPanelModel.resolve(
            hasCredential: credential.hasStoredCredential,
            phase: state.current,
            fleetId: state.lastFleetId
        )
        return [
            String(describing: state.current),
            String(describing: state.lastFleetId),
            String(describing: panel),
            outcome.map { String(describing: $0) } ?? "",
        ].joined(separator: " | ")
    }

    // MARK: - A7 · every failure path

    func testTheCredentialNeverReachesAnObservableSurfaceOnAnyPath() {
        let paths: [(String, RedeemOutcome, IssueOutcome?)] = [
            ("success", .paired(fleetId: "flt_9", credential: Self.sentinel), nil),
            ("malformed", .refused(.malformed, message: "no"), nil),
            ("locked out", .refused(.lockedOut, message: "paused until 09:56"), nil),
            ("unknown", .refused(.unknown, message: "no such code"), nil),
            ("expired", .refused(.expired, message: "expired at 14:26"), nil),
            ("spent", .refused(.spent, message: "already used"), nil),
            ("transport failure", .failed("This Mac could not reach the fleet."), nil),
            ("issue failed", .paired(fleetId: "f", credential: Self.sentinel),
             IssueOutcome.failed("This Mac could not reach the fleet.")),
        ]

        for (name, redeem, issue) in paths {
            let (coordinator, state, credential) = coordinator(redeem: redeem, issue: issue)
            coordinator.start()
            let surface = observableSurface(outcome: nil, state: state, credential: credential)
            XCTAssertFalse(surface.contains(Self.sentinel),
                           "\(name): the credential reached something a person or a diagnostic can read")
        }
    }

    func testTheCredentialIsNowhereAfterASUCCESSFULPairing() {
        let (coordinator, state, credential) = coordinator(
            redeem: .paired(fleetId: "flt_9", credential: Self.sentinel)
        )
        coordinator.start()

        XCTAssertEqual(credential.current, Self.sentinel, "it did land in the store...")
        let surface = observableSurface(outcome: .pairingStarted, state: state, credential: credential)
        XCTAssertFalse(surface.contains(Self.sentinel),
                       "...and nowhere a person can read — this is the path where a leak is likeliest, because there IS a credential to leak")
    }

    func testTheAlreadyPairedAndAlreadyPairingRefusalsCarryNothing() {
        let held = DeviceCredential.stub(Self.sentinel)
        let (coordinator, state, credential) = coordinator(
            redeem: .paired(fleetId: "f", credential: "unused"), credential: held
        )
        let outcome = coordinator.start()
        XCTAssertEqual(outcome, .alreadyPaired)

        let surface = observableSurface(outcome: .alreadyPaired, state: state, credential: credential)
        XCTAssertFalse(surface.contains(Self.sentinel),
                       "a Mac that already holds one is exactly the case where the guard has the credential in hand")
    }

    /// The negative control.
    ///
    /// Without it, every assertion above would pass unchanged if `observableSurface`
    /// looked in the wrong place, or if `String(describing:)` quietly stopped
    /// rendering associated values. This drives the same probe over a state that
    /// genuinely carries the sentinel and requires it to be found.
    func testTheProbeItselfFiresWhenACredentialReallyIsPresent() {
        let leaky = PairingState()
        leaky.publish(.refused("Bearer \(Self.sentinel) was rejected"))
        let surface = observableSurface(
            outcome: .refusedPairing("Bearer \(Self.sentinel) was rejected"),
            state: leaky,
            credential: .stub(nil)
        )
        XCTAssertTrue(surface.contains(Self.sentinel),
                      "the sweep must be capable of failing, or it is not a check")
    }

    // MARK: - A8 · the shell opens no socket

    private var sources: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/DossierRunLifecycleTests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/apps/macos
            .appendingPathComponent("Sources")
    }

    /// Matched on **usage**, not on the word: `VaultRow` mentions `URLSession` in a
    /// doc comment saying the shell has none, and a scan that failed on that would
    /// be punishing the comment for being right.
    private func filesUsingURLSession(in target: String) throws -> [String] {
        let root = sources.appendingPathComponent(target)
        var found: [String] = []
        let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
        while let url = enumerator?.nextObject() as? URL {
            guard url.pathExtension == "swift" else { continue }
            let text = try String(contentsOf: url, encoding: .utf8)
            let uses = text.contains("URLSession.shared")
                || text.contains("URLSession(")
                || text.contains(".dataTask(")
            if uses { found.append(url.lastPathComponent) }
        }
        return found.sorted()
    }

    func testTheShellTargetsOpenNoSockets() throws {
        for target in ["AppMain", "DossierUI"] {
            XCTAssertEqual(try filesUsingURLSession(in: target), [],
                           "\(target) records intents and reads status; the host is what makes requests")
        }
    }

    /// The negative control for the scan: the same probe over the target that
    /// genuinely does make requests must find them. Otherwise "no sockets in the
    /// shell" would also be true of a scan pointed at nothing.
    func testTheSocketScanFindsTheTargetThatREALLYMakesRequests() throws {
        let found = try filesUsingURLSession(in: "DossierRunLifecycle")
        XCTAssertTrue(found.contains("PairingTransport.swift"))
        XCTAssertTrue(found.contains("ProgressTransport.swift"))
    }

    // MARK: - A11 · the decision was not re-litigated in code

    /// The two routes this feature is built against are the ones it must not change.
    /// Asserted here as the paths the transport calls, so a rename or a re-route is a
    /// failing test rather than a quiet API change.
    func testTheTwoRoutesAreTheOnesTheDecisionNamed() throws {
        let transport = try String(
            contentsOf: sources
                .appendingPathComponent("DossierRunLifecycle/Host/PairingTransport.swift"),
            encoding: .utf8
        )
        XCTAssertTrue(transport.contains("/v1/pairing/\\(path)"))
        XCTAssertTrue(transport.contains("path: \"codes\""))
        XCTAssertTrue(transport.contains("path: \"redeem\""))
    }
}
