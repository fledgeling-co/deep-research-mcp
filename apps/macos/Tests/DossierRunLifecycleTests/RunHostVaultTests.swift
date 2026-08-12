import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The whole path, driven end to end with no network: a button writes an intent
/// file, one `tick` performs it, and `status.json` carries what came back.
///
/// This is the test that would have failed before this feature and passed
/// afterwards, and it is the only one here that proves the parts are actually
/// joined. `VaultCoordinatorTests` proves each guard; this proves the wiring —
/// a coordinator that works and is never called is exactly the state the two
/// vault intents were already in.
final class RunHostVaultTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!
    private var transport: RecordingVaultTransport!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-host-vault-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
        transport = RecordingVaultTransport()
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Harness

    private func makeHost(
        credential: String? = "device-credential",
        key: String? = "AIzaTHEKEY0123456789",
        endpoint: String = "https://app.dossier.fledgeling.app"
    ) -> RunHost {
        let backend = InMemorySecretBackend()
        if let key { try? backend.set(key, account: "gemini") }
        let coordinator = VaultCoordinator(
            transport: transport,
            credential: .stub(credential),
            keys: ProviderKeyStore(backend: backend),
            endpoint: { endpoint }
        )
        let dispatcher = RunDispatcher(
            engine: RunEngine(
                journal: RunJournal(paths: storePaths),
                writer: StatusWriter(paths: paths, now: { self.now }),
                inbox: IntentInbox(paths: paths),
                clock: { self.now },
                jitter: { $0 },
                zoneOffset: 0
            ),
            spawner: HostFakeSpawner(),
            transcript: RunTranscript(paths: storePaths),
            planner: CataloguePlanner(),
            probe: { [] },
            ambientEnvironment: ["PATH": "/usr/bin"],
            clock: { self.now },
            terminateGrace: 0
        )
        return RunHost(
            dispatcher: dispatcher,
            inbox: IntentInbox(paths: paths),
            clock: { self.now },
            vault: coordinator
        )
    }

    private func writeIntent(_ kind: Intent.Kind, provider: String = "gemini") throws {
        var payload = [IntentPayload.provider: provider]
        if kind == .depositKey {
            payload[IntentPayload.acknowledgedDisclosure] = String(VaultDisclosure.version)
        }
        try IntentWriter(paths: paths, now: { self.now }).record(kind, payload: payload)
    }

    private func publishedSnapshot() -> StatusSnapshot {
        StatusReader(paths: paths).load().snapshot
    }

    private func board(state: String = "held") -> StatusSnapshot.VaultStatus {
        let body: [String: Any] = [
            "entries": [[
                "provider": "gemini", "state": state,
                "maskedKey": "AIza••••••••••••3f2a",
                "depositedAt": 1_000, "revokedAt": NSNull(), "revokedReason": NSNull(),
                "lastReleasedAt": NSNull(), "lastReleasedRunId": NSNull(), "releaseCount": 0,
            ]],
            "acceptingDeposits": true,
            "unavailableReason": NSNull(),
            "now": 2_000,
        ]
        return try! VaultBoard.decode(
            try! JSONSerialization.data(withJSONObject: body), now: 2_000
        )
    }

    // MARK: - The path that was dead

    func testADepositIntentBecomesAnActualRequestOnOneTick() throws {
        let host = makeHost()
        transport.defaultOutcome = .ok(board())
        try writeIntent(.depositKey)

        let report = host.tick(now: now)

        XCTAssertEqual(report.consumed, 1, "the intent must be consumed, or it is re-read for ever")
        XCTAssertEqual(
            report.outcomes,
            [.vaultRequested(kind: .deposit, provider: "gemini")],
            "before this feature this was .ownedElsewhere(.depositKey) and nothing happened at all"
        )
        XCTAssertEqual(transport.deposits.count, 1)
        XCTAssertEqual(transport.deposits.first?.key, "AIzaTHEKEY0123456789")
    }

    func testARevokeIntentBecomesAnActualRequestOnOneTick() throws {
        let host = makeHost()
        transport.defaultOutcome = .ok(board(state: "revoked"))
        try writeIntent(.revokeKey)

        let report = host.tick(now: now)

        XCTAssertEqual(report.outcomes, [.vaultRequested(kind: .revoke, provider: "gemini")])
        XCTAssertEqual(transport.revocations.count, 1)
    }

    /// The other half: the board reaches the file the shell reads.
    func testTheBoardReachesStatusJsonWhereTheSettingsRowReadsIt() throws {
        let host = makeHost()
        transport.defaultOutcome = .ok(board())

        host.tick(now: now)   // the read goes out and answers synchronously
        host.tick(now: now)   // and publishes on the next pass

        let snapshot = publishedSnapshot()
        XCTAssertEqual(snapshot.vault.entries.count, 1)
        XCTAssertEqual(snapshot.vault.entries.first?.provider, "Google Gemini")
        XCTAssertEqual(snapshot.vault.entries.first?.state, .held)
        XCTAssertEqual(snapshot.vault.acceptingDeposits, true)
    }

    /// A Mac that cannot ask must not publish a board that claims no key is held.
    func testAnUnpairedMacPublishesAnUnreportedBoardRatherThanAnEmptyOne() throws {
        let host = makeHost(credential: nil)

        host.tick(now: now)

        let snapshot = publishedSnapshot()
        XCTAssertTrue(transport.calls.isEmpty)
        XCTAssertEqual(snapshot.vault, .unreported,
                       "an empty board renders as 'Not deposited', which claims something nobody checked")
    }

    // MARK: - A failure stays legible

    func testAFailedDepositReachesTheAttentionListRatherThanBeingDropped() throws {
        let host = makeHost()
        transport.defaultOutcome = .failed("The vault could not be reached.")
        try writeIntent(.depositKey)

        host.tick(now: now)   // the call goes out and fails
        host.tick(now: now)   // its notice publishes on the next pass

        let snapshot = publishedSnapshot()
        let vaultRows = snapshot.attention.filter { $0.message.contains("Gemini") }
        XCTAssertEqual(vaultRows.count, 1, "a failed deposit that says nothing is a silently dropped intent")
        XCTAssertEqual(vaultRows.first?.kind, .refusal,
                       "something the person asked for did not happen — not .delivery, which is a progress report's")
        XCTAssertTrue(snapshot.needsAttention)
    }

    func testADepositWithNoKeyOnThisMacIsRefusedAndSaidOutLoud() throws {
        let host = makeHost(key: nil)
        try writeIntent(.depositKey)

        let report = host.tick(now: now)

        // `deposits`, not `calls`: the same tick also reads the board, so the
        // meaningful assertion is that no DEPOSIT was attempted — the read is
        // supposed to happen.
        XCTAssertTrue(transport.deposits.isEmpty)
        XCTAssertEqual(report.refusals.count, 1,
                       "TickReport.refusals is what carries a synchronous refusal to the attention list")
        let snapshot = publishedSnapshot()
        XCTAssertEqual(snapshot.attention.filter { $0.kind == .refusal }.count, 1)
    }

    /// The tick must not stall behind a wedged server, and the row must say so.
    func testAWedgedServerCostsASocketAndNotATick() throws {
        let host = makeHost()
        transport.stalls = true
        try writeIntent(.depositKey)

        host.tick(now: now)
        host.tick(now: now)

        let snapshot = publishedSnapshot()
        XCTAssertEqual(snapshot.vault.pending, ["gemini"],
                       "the row shows a working state rather than appearing to have ignored the press")
    }

    /// Nothing about a vault call belongs in a run's durable history.
    func testAVaultIntentJournalsNothing() throws {
        let host = makeHost()
        try writeIntent(.depositKey)
        host.tick(now: now)
        XCTAssertTrue(publishedSnapshot().runs.isEmpty,
                      "depositing a key is a machine-level change; journalling it would attribute it to whichever run happened to be open")
    }
}
