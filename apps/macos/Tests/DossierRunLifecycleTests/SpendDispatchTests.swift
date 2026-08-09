import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The caller. `RunEngine.commitSpend` had none, and these are the assertions
/// that say it now does — through the real dispatcher, with a fake spawner, so
/// no process runs and no money could move even if the code were wrong.
final class SpendDispatchTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!
    private var spawner: FakeSpawner!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-spend-dispatch-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
        spawner = FakeSpawner()
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Harness

    /// An authority that answers whatever the test wants, and records what it was
    /// asked — the request itself is an assertion target, because charging for a
    /// runner other than the one about to execute is the defect this seam exists
    /// to make impossible.
    private final class StubAuthority: SpendAuthorising, @unchecked Sendable {
        private let lock = NSLock()
        private let answer: SpendAuthorisation
        private(set) var requests: [SpendRequest] = []

        init(_ answer: SpendAuthorisation) { self.answer = answer }

        func authorise(_ request: SpendRequest) -> SpendAuthorisation {
            lock.lock()
            requests.append(request)
            lock.unlock()
            return answer
        }
    }

    private func makeEngine() -> RunEngine {
        RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths, now: { self.now }),
            inbox: IntentInbox(paths: paths),
            clock: { self.now },
            jitter: { _ in 0 },
            zoneOffset: 0
        )
    }

    private func makeDispatcher(
        _ engine: RunEngine,
        authority: SpendAuthorising = UnbudgetedSpendAuthority(),
        runner: RunnerDescriptor = RunnerCatalogue.claudeOpus,
        path: String = "/usr/local/bin/claude"
    ) -> RunDispatcher {
        RunDispatcher(
            engine: engine,
            spawner: spawner,
            transcript: RunTranscript(paths: storePaths),
            planner: CataloguePlanner(),
            authority: authority,
            probe: {
                [RunnerStatus(
                    descriptor: runner,
                    state: .ready,
                    resolvedPath: URL(fileURLWithPath: path),
                    version: "2.1.226",
                    identifiedBy: .versionString
                )]
            },
            ambientEnvironment: ["PATH": "/usr/bin"],
            clock: { self.now },
            terminateGrace: 0
        )
    }

    @discardableResult
    private func start(
        _ engine: RunEngine,
        memberId: String = "claudeOpus",
        tier: RunTier = .fast
    ) -> (String, [EngineAction]) {
        let started = engine.start(RunEngine.StartRequest(
            intentId: "11111111-2222-3333-4444-555555555555",
            title: "Vector DB memory claims",
            question: "What do vector database vendors claim about memory?",
            runnerLine: "claude-cli · \(tier.rawValue)",
            targetName: "Studio Mac",
            originDeviceId: "dev-1",
            estimateLowCents: 100, estimateHighCents: 300,
            tier: tier,
            members: [(id: memberId, label: "claude-cli")]
        ))
        return (started.runId, started.actions)
    }

    private func kinds(_ runId: String) -> [RunEvent.Kind] {
        RunJournal(paths: storePaths).load(runId: runId).events.map(\.kind)
    }

    /// A genuine refusal, produced by the real `BudgetGuard` rather than typed
    /// out here.
    ///
    /// `SpendRefusal` has no public initialiser — only `BudgetGuard` builds one —
    /// and driving the guard is the better test anyway: the sentence asserted
    /// below is then the product's own, not one this file invented and agreed
    /// with itself about.
    private func realRefusal(
        limitCents: Cents = 2500, settledCents: Cents = 2500
    ) throws -> SpendRefusal {
        let decision = BudgetGuard.decide(
            standings: [ProviderStanding(
                provider: .vercel,
                budget: BudgetLimit(provider: .vercel, limitCents: limitCents),
                settledCents: settledCents,
                periodResetLabel: "1 Sep"
            )],
            estimateLowUsd: 3, estimateHighUsd: 7,
            requested: [.vercel]
        )
        guard case let .refused(refusals, _) = decision else {
            throw XCTSkip("the guard was expected to refuse this standing")
        }
        return try XCTUnwrap(refusals.first)
    }

    // MARK: - A1: the commit happens, and happens first

    func testEveryDispatchCommitsSpendBeforeItSpawns() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        makeDispatcher(engine).perform(actions)

        XCTAssertEqual(spawner.invocations.count, 1, "it still spawned")

        let order = kinds(runId)
        let committed = try XCTUnwrap(order.firstIndex(of: .spendCommitted))
        let dispatched = try XCTUnwrap(order.firstIndex(of: .memberDispatched))
        XCTAssertLessThan(
            committed, dispatched,
            "a child must not exist without a durable record of what it may cost"
        )
    }

    /// The authority is asked about the runner `RunnerGuard` accepted, at the
    /// tier the run was started with — not about what the composer requested and
    /// not about the run-level estimate.
    func testTheAuthorityIsAskedAboutTheRunnerThatWillActuallyExecute() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine, tier: .max)
        let authority = StubAuthority(.allowed(cents: 700))
        makeDispatcher(engine, authority: authority).perform(actions)

        XCTAssertEqual(authority.requests.count, 1)
        let request = try XCTUnwrap(authority.requests.first)
        XCTAssertEqual(request.runner, .claudeOpus)
        XCTAssertEqual(request.tier, .max)
        XCTAssertEqual(request.runId, runId)
        XCTAssertEqual(request.memberId, "claudeOpus")
    }

    /// A run that reserved and then crashed before spawning must not be refused
    /// against **its own** reservation when it recovers.
    ///
    /// The member's open reservation is in the standings the authority reads, so
    /// re-asking would see the ceiling spent by the very run asking to use it —
    /// and a recoverable run would die of its own bookkeeping. A reservation
    /// already held is already authorised; it is not asked about twice.
    func testARecoveredDispatchIsNotReAuthorisedAgainstItsOwnReservation() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine, memberId: "codex")

        // The state a crash between the commit and the spawn leaves.
        engine.commitSpend(runId: runId, memberId: "codex", cents: 300)

        let refusing = StubAuthority(.refused(try realRefusal()))
        let dispatcher = makeDispatcher(
            engine, authority: refusing,
            runner: RunnerCatalogue.codex, path: "/usr/local/bin/codex"
        )
        dispatcher.perform([.dispatch(runId: runId, memberId: "codex")])

        XCTAssertTrue(refusing.requests.isEmpty, "the spend was already authorised")
        XCTAssertEqual(spawner.invocations.count, 1, "and the run recovers rather than dying")
        XCTAssertEqual(engine.record(runId)?.committedCents, 300, "still one reservation")
    }

    /// A free member retried does not re-reserve either.
    ///
    /// `$0` leaves `committedCents` at zero, so a cents-based idempotence guard
    /// reads "nothing reserved" every time and writes another `reserved $0.00`
    /// line into the run's own terminal block — an event claiming a reservation
    /// it did not make.
    func testAFreeMemberRedispatchedDoesNotReserveAgain() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine)
        dispatcher.perform(actions)

        // The child dies transiently; a free member retries.
        spawner.finish(ProcessExit(code: nil, signalName: "SIGKILL"))
        XCTAssertEqual(engine.record(runId)?.members[0].state, .retrying)

        now = now.addingTimeInterval(600)
        dispatcher.tick(now: now)

        XCTAssertEqual(
            kinds(runId).filter { $0 == .spendCommitted }.count, 1,
            "one member, one reservation, however many attempts"
        )
    }

    // MARK: - A3: the $0 path is the same path

    func testASubscriptionRunnerCommitsZeroRatherThanSkippingTheCall() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        makeDispatcher(engine).perform(actions)

        XCTAssertTrue(kinds(runId).contains(.spendCommitted), "the event is written at $0")

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.committedCents, 0)
        XCTAssertFalse(
            record.members[0].spendCommitted,
            "a free reservation must leave recovery armed"
        )
    }

    /// "Free today" is narrower than it reads. `codex` is `.unconfirmed`, and
    /// `ResearchEstimate` gives an unconfirmed runner the tier band rather than
    /// `$0` — deliberately, because `$0` would be a promise nobody verified. So a
    /// real, non-zero reservation is reachable the day this ships.
    ///
    /// (The runner is a row in the product's catalogue and the spawner is a fake;
    /// nothing here invokes anything. `external-model-clis: off` governs this
    /// fleet's own tooling, not the product's runner table.)
    func testAnUnconfirmedRunnerCommitsARealAmountToday() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine, memberId: "codex")
        makeDispatcher(
            engine, runner: RunnerCatalogue.codex, path: "/usr/local/bin/codex"
        ).perform(actions)

        let record = try XCTUnwrap(engine.record(runId))
        let expected = ResearchEstimate.cents(tier: .fast, billing: .unconfirmed).high
        XCTAssertEqual(record.committedCents, expected)
        XCTAssertGreaterThan(expected, 0)
        XCTAssertTrue(record.members[0].spendCommitted)
    }

    // MARK: - A2: the committed figure is the composer's own function

    func testTheCommittedFigureIsTheBandTheComposerWouldHaveShown() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine, memberId: "codex", tier: .max)
        makeDispatcher(
            engine, runner: RunnerCatalogue.codex, path: "/usr/local/bin/codex"
        ).perform(actions)

        // The same call `ComposerModel.estimate` makes to draw the card.
        let descriptor = RunnerCatalogue.descriptor(for: .codex)
        let card = ResearchEstimate.cents(tier: .max, billing: descriptor.billing)

        XCTAssertEqual(engine.record(runId)?.committedCents, card.high)
        XCTAssertNotEqual(
            card.high, 300,
            "and it is the MAX band, so it did not come from the run's fast-tier estimate"
        )
    }

    // MARK: - A4: a refusal is a value

    func testABudgetRefusalStopsTheSpawnAndStatesItsOwnSentence() throws {
        let refusal = try realRefusal()
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        makeDispatcher(engine, authority: StubAuthority(.refused(refusal))).perform(actions)

        XCTAssertEqual(spawner.invocations.count, 0, "nothing may start")
        XCTAssertFalse(kinds(runId).contains(.spendCommitted), "and nothing is reserved")

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.members[0].state, .failed)
        // Verbatim, not rebuilt from a code: this is the sentence the mock's
        // refusal card renders.
        XCTAssertTrue(
            record.lines.contains { $0.text == refusal.message },
            record.lines.map(\.text).joined(separator: " | ")
        )
    }

    /// A refusal does not retry. The ceiling does not move on a backoff, and
    /// spending 30 attempts against a budget makes a refusal read as a hang.
    func testARefusedRunIsPermanentRatherThanRetried() throws {
        let refusal = try realRefusal()
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let remaining = makeDispatcher(engine, authority: StubAuthority(.refused(refusal)))
            .perform(actions)

        XCTAssertEqual(engine.record(runId)?.members[0].failure, .permanent)
        XCTAssertFalse(remaining.contains { if case .dispatch = $0 { return true }; return false })
        XCTAssertTrue(remaining.contains { if case .settled = $0 { return true }; return false })
    }

    // MARK: - A5: a spawn that never happened gives the money back

    func testAFailedSpawnReleasesTheReservationItTook() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine, memberId: "codex")
        spawner.throwOnSpawn = .couldNotSpawn("no such file")

        makeDispatcher(
            engine,
            authority: StubAuthority(.allowed(cents: 300)),
            runner: RunnerCatalogue.codex,
            path: "/usr/local/bin/codex"
        ).perform(actions)

        let order = kinds(runId)
        XCTAssertTrue(order.contains(.spendCommitted), "it did reserve")
        XCTAssertTrue(order.contains(.spendReleased), "and gave it back")

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.committedCents, 0)
        XCTAssertEqual(record.members[0].committedCents, 0)
    }

    /// The release must not turn into a general refund. This is the same failure
    /// path as above except that the child existed, and the estimate stands.
    func testAChildThatRanAndThenDiedKeepsItsReservation() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine, memberId: "codex")
        makeDispatcher(
            engine,
            authority: StubAuthority(.allowed(cents: 300)),
            runner: RunnerCatalogue.codex,
            path: "/usr/local/bin/codex"
        ).perform(actions)

        spawner.finish(ProcessExit(code: 1, signalName: nil))

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.members[0].committedCents, 300)
        XCTAssertFalse(kinds(runId).contains(.spendReleased))
    }
}
