import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// Every kind of intent, including the seven this host does not own.
///
/// The load-bearing assertion is `testEveryIntentKindIsRouted`, which iterates
/// `Intent.Kind.allCases`. A kind added later fails here rather than piling up
/// unread in a directory that is re-parsed twelve times a minute.
final class IntentRouterTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!
    private var spawner: HostFakeSpawner!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-router-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
        spawner = HostFakeSpawner()
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private let machine = StatusSnapshot.Machine(id: "m1", name: "Studio Mac", keyed: true)

    private func makeRouter(pairing: PairingCoordinator? = nil) -> (RunDispatcher, IntentRouter) {
        let engine = RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths, now: { self.now }),
            inbox: IntentInbox(paths: paths),
            clock: { self.now },
            jitter: { _ in 0 },
            zoneOffset: 0
        )
        let dispatcher = RunDispatcher(
            engine: engine,
            spawner: spawner,
            transcript: RunTranscript(paths: storePaths),
            planner: CataloguePlanner(),
            probe: { [
                RunnerStatus(
                    descriptor: RunnerCatalogue.claudeOpus,
                    state: .ready,
                    resolvedPath: URL(fileURLWithPath: "/bin/echo"),
                    version: "claude code 2.1.226",
                    identifiedBy: .versionString
                ),
            ] },
            ambientEnvironment: ["PATH": "/usr/bin"],
            clock: { self.now },
            terminateGrace: 0
        )
        return (dispatcher, IntentRouter(dispatcher: dispatcher, machine: { [machine] in machine }, pairing: pairing))
    }

    private func intent(
        _ kind: Intent.Kind,
        _ payload: [String: String] = [:],
        id: String = UUID().uuidString
    ) -> Intent {
        Intent(id: id, createdAt: Int(now.timeIntervalSince1970 * 1000), kind: kind, payload: payload)
    }

    private var startPayload: [String: String] {
        [
            IntentPayload.question: "What do vector database vendors claim?",
            IntentPayload.runner: RunnerID.claudeOpus.rawValue,
            IntentPayload.tier: RunTier.fast.rawValue,
            IntentPayload.targetId: IntentPayload.thisMachine,
        ]
    }

    // MARK: - Totality

    /// The one that matters. A `Kind` added later has to be decided about here,
    /// not discovered as an unread file six months on.
    func testEveryIntentKindIsRoutedToSomeOutcome() {
        let (_, router) = makeRouter()
        for kind in Intent.Kind.allCases {
            let payload = kind == .startResearch ? startPayload : [:]
            let routing = router.route(intent(kind, payload))
            switch routing.outcome {
            case .startedRun, .refusedRun, .cancelledRun, .stopWasAmbiguous,
                 .stopHadNothingToStop, .noted, .ownedElsewhere,
                 .budgetSet, .budgetCleared, .refusedBudget,
                 .pairingStarted, .refusedPairing, .alreadyPaired, .alreadyPairing,
                 .vaultRequested, .refusedVault:
                continue
            }
        }
    }

    /// `setBudget` left this list when `DOS-mac-unrendered-states` gave it a
    /// route: it is the one thing on this Mac that produces a spending ceiling,
    /// and while it was consumed-and-discarded no run could be refused for money.
    func testTheKindsThisHostDoesNotOwnAreNamedRatherThanIgnored() {
        let (_, router) = makeRouter()
        let elsewhere: [Intent.Kind] = [
            .renameDevice, .providerKeyChanged,
            .loadOlderTransactions, .startTopUp, .seePlans,
        ]
        for kind in elsewhere {
            XCTAssertEqual(router.route(intent(kind)).outcome, .ownedElsewhere(kind))
        }
    }

    func testActivationIsLivenessAndJournalsNothing() {
        let (dispatcher, router) = makeRouter()
        XCTAssertEqual(router.route(intent(.shellDidActivate)).outcome, .noted)
        XCTAssertEqual(dispatcher.withEngine { $0.allRecords.count }, 0)
    }

    // MARK: - Pairing (DOS-mac-pairing-redeem)

    private func pairingCoordinator(
        transport: RecordingPairingTransport,
        credential: DeviceCredential = .stub(nil)
    ) -> PairingCoordinator {
        PairingCoordinator(
            transport: transport,
            credential: credential,
            state: PairingState(),
            endpoint: { "https://app.dossier.fledgeling.app" },
            installationId: { "install-abcdefgh" },
            machineName: { "Studio Mac" }
        )
    }

    func testThePairingIntentReachesTheCoordinator() {
        let transport = RecordingPairingTransport()
        let (dispatcher, router) = makeRouter(pairing: pairingCoordinator(transport: transport))

        let routing = router.route(intent(.pairThisMac))

        XCTAssertEqual(routing.outcome, .pairingStarted)
        XCTAssertEqual(transport.issueCount, 1)
        XCTAssertTrue(routing.actions.isEmpty)
        XCTAssertEqual(dispatcher.withEngine { $0.allRecords.count }, 0,
                       "pairing is not a run event — journalling it would attribute a machine-level change to whichever run was open")
    }

    func testAPairedMacIsToldSoRatherThanPairingASecondTime() {
        let transport = RecordingPairingTransport()
        let (_, router) = makeRouter(
            pairing: pairingCoordinator(transport: transport, credential: .stub("cred_existing"))
        )

        XCTAssertEqual(router.route(intent(.pairThisMac)).outcome, .alreadyPaired)
        XCTAssertEqual(transport.issueCount, 0, "no second fleet is created")
    }

    func testARouterWithNoPairingCoordinatorStillConsumesTheIntent() {
        let (_, router) = makeRouter()
        XCTAssertEqual(router.route(intent(.pairThisMac)).outcome, .ownedElsewhere(.pairThisMac),
                       "an unconsumed intent is re-read twelve times a minute for ever")
    }

    // MARK: - Start

    func testAStartIntentCreatesARunAndDispatchesIt() {
        let (dispatcher, router) = makeRouter()
        let routing = router.route(intent(.startResearch, startPayload))

        guard case let .startedRun(runId) = routing.outcome else {
            return XCTFail("expected a started run, got \(routing.outcome)")
        }
        XCTAssertEqual(spawner.spawnCount, 1)
        let record = dispatcher.withEngine { $0.record(runId) }
        XCTAssertEqual(record?.members.first?.id, RunnerID.claudeOpus.rawValue)
        XCTAssertEqual(record?.members.first?.label, "claude-cli")
    }

    func testAnEmptyQuestionIsRefusedAndCreatesNothing() {
        let (dispatcher, router) = makeRouter()
        var payload = startPayload
        payload[IntentPayload.question] = "   "

        guard case let .refusedRun(message) = router.route(intent(.startResearch, payload)).outcome else {
            return XCTFail("an empty question must be refused")
        }
        XCTAssertTrue(message.contains("no question"), message)
        XCTAssertEqual(dispatcher.withEngine { $0.allRecords.count }, 0)
        XCTAssertEqual(spawner.spawnCount, 0)
    }

    /// The Vercel AI SDK has no command line, so a run created for it could only
    /// ever fail at dispatch. Refusing before the run exists means nobody is
    /// shown a failed run for something that was never startable.
    func testAHostedSDKRunnerIsRefusedBeforeARunIsCreated() {
        let (dispatcher, router) = makeRouter()
        var payload = startPayload
        payload[IntentPayload.runner] = RunnerID.vercelAISDK.rawValue

        guard case let .refusedRun(message) = router.route(intent(.startResearch, payload)).outcome else {
            return XCTFail("a runner with no argv must be refused")
        }
        XCTAssertTrue(message.contains("command line"), message)
        XCTAssertEqual(dispatcher.withEngine { $0.allRecords.count }, 0)
    }

    func testAnUnknownTierFallsBackToFastRatherThanToTheExpensiveOne() {
        let (dispatcher, router) = makeRouter()
        var payload = startPayload
        payload[IntentPayload.tier] = "enormous"

        guard case let .startedRun(runId) = router.route(intent(.startResearch, payload)).outcome else {
            return XCTFail("a bad tier must not block the run")
        }
        XCTAssertEqual(dispatcher.withEngine { $0.record(runId) }?.runnerLine, "claude-cli · fast")
    }

    // MARK: - Stop

    func testStopWithARunIdCancelsThatRun() {
        let (dispatcher, router) = makeRouter()
        guard case let .startedRun(runId) = router.route(intent(.startResearch, startPayload)).outcome else {
            return XCTFail("setup")
        }

        let routing = router.route(intent(.stopRun, [IntentPayload.runId: runId]))
        XCTAssertEqual(routing.outcome, .cancelledRun(runId))
        let state = dispatcher.withEngine {
            $0.record(runId)?.decision(now: Int(now.timeIntervalSince1970 * 1000)).state
        }
        XCTAssertEqual(state, .cancelled)
    }

    /// The menu's ⌘. carries no run, and one live run is the only reading with a
    /// single answer.
    func testStopWithNoRunIdCancelsTheOnlyLiveRun() {
        let (dispatcher, router) = makeRouter()
        guard case let .startedRun(runId) = router.route(intent(.startResearch, startPayload)).outcome else {
            return XCTFail("setup")
        }
        XCTAssertEqual(router.route(intent(.stopRun)).outcome, .cancelledRun(runId))
        _ = dispatcher
    }

    /// Guessing here is how somebody loses the wrong hour of work.
    func testStopWithNoRunIdAndTwoLiveRunsCancelsNothing() {
        let (dispatcher, router) = makeRouter()
        _ = router.route(intent(.startResearch, startPayload, id: "aaaa1111"))
        _ = router.route(intent(.startResearch, startPayload, id: "bbbb2222"))

        XCTAssertEqual(router.route(intent(.stopRun)).outcome, .stopWasAmbiguous(liveRuns: 2))
        let cancelled = dispatcher.withEngine { engine in
            engine.allRecords.filter { $0.finishedAt != nil }.count
        }
        XCTAssertEqual(cancelled, 0, "an ambiguous stop stopped something")
    }

    func testStopWithNothingRunningSaysSoRatherThanFailing() {
        let (_, router) = makeRouter()
        XCTAssertEqual(router.route(intent(.stopRun)).outcome, .stopHadNothingToStop)
    }

    // MARK: - The provisional title

    func testTheTitleQuotesThePersonRatherThanInventingSomething() {
        XCTAssertEqual(
            ProvisionalTitle.from("What do vector DB vendors claim? And who checked?"),
            "What do vector DB vendors claim"
        )
    }

    func testALongTitleIsCutAtAWordBoundary() {
        let title = ProvisionalTitle.from(String(repeating: "alpha ", count: 40))
        XCTAssertLessThanOrEqual(title.count, ProvisionalTitle.maximumLength + 1)
        XCTAssertTrue(title.hasSuffix("…"))
        XCTAssertFalse(title.hasSuffix("alph…"), "cut mid-word reads as a rendering fault")
    }

    func testAQuestionOfOnlyWhitespaceStillYieldsALabel() {
        XCTAssertEqual(ProvisionalTitle.from("   \n  "), "Untitled run")
    }

    func testNewlinesDoNotSurviveIntoAOneLineLabel() {
        XCTAssertEqual(ProvisionalTitle.from("Vector\nDB\nmemory"), "Vector DB memory")
    }
}
