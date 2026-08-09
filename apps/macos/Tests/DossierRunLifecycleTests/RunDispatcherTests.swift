import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The adapter, with a fake spawner. No process here — the real ones live in
/// `SystemProcessSpawnerTests`, and the point of this suite is the decisions
/// around a spawn rather than the spawn itself.
final class RunDispatcherTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!
    private var spawner: FakeSpawner!
    private var probeCount = 0

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-dispatch-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
        spawner = FakeSpawner()
        probeCount = 0
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Harness

    private func status(
        _ descriptor: RunnerDescriptor,
        _ state: RunnerState,
        path: String? = "/usr/local/bin/claude"
    ) -> RunnerStatus {
        RunnerStatus(
            descriptor: descriptor,
            state: state,
            resolvedPath: path.map { URL(fileURLWithPath: $0) },
            version: "claude code 2.1.226",
            identifiedBy: .versionString
        )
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
        probing statuses: [RunnerStatus]? = nil,
        environment: [String: String] = ["PATH": "/usr/bin", "ANTHROPIC_API_KEY": "sk-should-not-travel"],
        progressInterval: TimeInterval = RunDispatcher.defaultProgressInterval
    ) -> RunDispatcher {
        let fixed = statuses ?? [status(RunnerCatalogue.claudeOpus, .ready)]
        return RunDispatcher(
            engine: engine,
            spawner: spawner,
            transcript: RunTranscript(paths: storePaths),
            planner: CataloguePlanner(),
            probe: { [self] in
                probeCount += 1
                return fixed
            },
            ambientEnvironment: environment,
            clock: { self.now },
            progressInterval: progressInterval,
            terminateGrace: 0
        )
    }

    @discardableResult
    private func start(_ engine: RunEngine, memberId: String = "claudeOpus") -> (String, [EngineAction]) {
        let started = engine.start(RunEngine.StartRequest(
            intentId: "11111111-2222-3333-4444-555555555555",
            title: "Vector DB memory claims, vendor by vendor",
            question: "What do vector database vendors claim about memory?",
            runnerLine: "claude · claude-opus-5 · effort high",
            targetName: "Studio Mac",
            originDeviceId: "dev-1",
            estimateLowCents: 100, estimateHighCents: 300,
            members: [(id: memberId, label: "claude-cli")]
        ))
        return (started.runId, started.actions)
    }

    private func member(_ engine: RunEngine, _ runId: String, _ id: String = "claudeOpus") throws
        -> RunRecord.Member {
        try XCTUnwrap(engine.record(runId)?.members.first { $0.id == id })
    }

    // MARK: - The spawn

    func testADispatchSpawnsTheDescriptorsOwnArgv() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine)

        dispatcher.perform(actions)

        XCTAssertEqual(spawner.invocations.count, 1)
        let invocation = try XCTUnwrap(spawner.invocations.first)
        XCTAssertEqual(invocation.executableURL.path, "/usr/local/bin/claude")
        // The effort and model flags the descriptor carries, in the order that
        // runner's own parser expects, with the prompt as one argv element.
        XCTAssertEqual(invocation.arguments, [
            "--effort", "high",
            "--model", "claude-opus-5",
            "-p", "/dossier-report What do vector database vendors claim about memory?",
        ])
        XCTAssertEqual(try member(engine, runId).state, .running)
    }

    func testTheEnvironmentIsTheAllowlistAndNotThisProcessEnvironment() throws {
        let engine = makeEngine()
        let (_, actions) = start(engine)
        let dispatcher = makeDispatcher(engine)
        dispatcher.perform(actions)

        let invocation = try XCTUnwrap(spawner.invocations.first)
        XCTAssertEqual(invocation.environment["PATH"], "/usr/bin")
        // Measured by the engine: this variable outranks the subscription in -p
        // mode and silently converts every call to per-token billing.
        XCTAssertNil(invocation.environment["ANTHROPIC_API_KEY"])
    }

    func testTheGuardIsReProbedOnEveryDispatchRatherThanOnce() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine)

        dispatcher.perform(actions)
        XCTAssertEqual(probeCount, 1)

        // A killed child, a retry, and a second dispatch: the machine is asked
        // again rather than remembered. CP §6.14.
        spawner.finish(ProcessExit(code: nil, signalName: "SIGKILL"))
        now = now.addingTimeInterval(60)
        dispatcher.tick(now: now, uptime: 60)
        XCTAssertEqual(probeCount, 2)
        XCTAssertEqual(spawner.invocations.count, 2)
    }

    // MARK: - Refusals

    func testAnAmbiguousBinaryIsNeverRun() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine, probing: [
            status(
                RunnerCatalogue.claudeOpus,
                .ambiguous(.versionDoesNotIdentify(reported: "2026.07.17-3e2a980"))
            ),
        ])

        dispatcher.perform(actions)

        XCTAssertTrue(spawner.invocations.isEmpty, "an unidentified binary must never be spawned")
        let failed = try member(engine, runId)
        XCTAssertEqual(failed.state, .failed)
        XCTAssertEqual(failed.failure, .permanent)
        let lines = try XCTUnwrap(engine.record(runId)).lines.map(\.text)
        XCTAssertTrue(lines.contains { $0.contains("does not identify it as Claude") })
        XCTAssertTrue(lines.contains { $0.contains("nothing has been charged") })
    }

    func testANotSignedInRunnerFailsRatherThanLoopingForHours() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine, probing: [status(RunnerCatalogue.claudeOpus, .presentUnauthed)])
        dispatcher.perform(actions)

        XCTAssertTrue(spawner.invocations.isEmpty)
        XCTAssertEqual(try member(engine, runId).failure, .permanent)
    }

    /// The row `RefusalBridge` exists for, end to end: a busy machine is not a
    /// broken install, and the run keeps its attempts.
    func testAProbeThatTimedOutRetriesRatherThanFailing() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine, probing: [
            status(RunnerCatalogue.claudeOpus, .ambiguous(.versionProbeTimedOut(milliseconds: 4_000))),
        ])
        dispatcher.perform(actions)

        XCTAssertTrue(spawner.invocations.isEmpty)
        let retrying = try member(engine, runId)
        XCTAssertEqual(retrying.state, .retrying)
        XCTAssertTrue(retrying.detail.hasPrefix("transient,"))
    }

    func testTheHostedSDKIsRefusedInWordsRatherThanOpaquely() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine, memberId: "vercelAISDK")
        let dispatcher = makeDispatcher(engine, probing: [
            RunnerStatus(descriptor: RunnerCatalogue.vercelAISDK, state: .ready),
        ])
        dispatcher.perform(actions)

        XCTAssertTrue(spawner.invocations.isEmpty)
        let lines = try XCTUnwrap(engine.record(runId)).lines.map(\.text)
        XCTAssertTrue(lines.contains { $0.contains("has no command line") })
        XCTAssertEqual(try member(engine, runId, "vercelAISDK").failure, .permanent)
    }

    func testAMemberIdThatNamesNoRunnerSaysSo() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine, memberId: "gemini")
        let dispatcher = makeDispatcher(engine)
        dispatcher.perform(actions)

        XCTAssertTrue(spawner.invocations.isEmpty)
        XCTAssertEqual(probeCount, 0, "there is nothing to re-probe for a runner that does not exist")
        let lines = try XCTUnwrap(engine.record(runId)).lines.map(\.text)
        XCTAssertTrue(lines.contains { $0.contains("names no runner this Mac knows how to start") })
    }

    func testASpawnThatFailsIsTransientRatherThanFatal() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        spawner.throwOnSpawn = .couldNotSpawn("Resource temporarily unavailable")
        let dispatcher = makeDispatcher(engine)
        dispatcher.perform(actions)

        // A fork that failed under load is not evidence that the job is
        // impossible — the existing classifier's default branch, unmodified.
        let retrying = try member(engine, runId)
        XCTAssertEqual(retrying.state, .retrying)
        XCTAssertTrue(retrying.detail.hasPrefix("transient,"))
    }

    // MARK: - How a child ends

    func testAKilledChildIsTransientAndRetries() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine)
        dispatcher.perform(actions)

        spawner.finish(ProcessExit(code: nil, signalName: "SIGKILL"))

        let retrying = try member(engine, runId)
        XCTAssertEqual(retrying.state, .retrying)
        // A retrying member's class is read from its detail line, not from
        // `Member.failure`: `RunRecord.replay` sets that field only on
        // `memberFailed`, so a member that is retrying carries nil. Noted rather
        // than changed — the record belongs to `DOS-run-lifecycle` and the line
        // the user reads is correct either way.
        XCTAssertEqual(retrying.detail, "transient, attempt 2 of 30")
    }

    func testAChildThatDiedAtArgumentParsingIsPermanent() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine)
        dispatcher.perform(actions)

        spawner.emit("error: unknown option '--effort'", channel: .standardError)
        spawner.finish(ProcessExit(code: 2))

        // Matched by a pattern that was already in `FailureClassifier`. This
        // feature added no signal table and no second set of rules.
        XCTAssertEqual(try member(engine, runId).failure, .permanent)
    }

    func testAChildThatExitsZeroSettlesTheRunDone() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine)
        dispatcher.perform(actions)

        spawner.emit("18 findings · 14 domains", channel: .standardOutput)
        spawner.finish(ProcessExit(code: 0))

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(try member(engine, runId).state, .done)
        XCTAssertEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .done)
    }

    // MARK: - Output

    func testProgressIsThrottledAndTheLastLineAlwaysLands() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine, progressInterval: 5)
        dispatcher.perform(actions)

        let before = try XCTUnwrap(engine.record(runId)).lines.count
        for index in 0..<200 {
            spawner.emit("searching \(index)", channel: .standardOutput)
        }
        // Two hundred lines inside one interval produce no journal events at all.
        XCTAssertEqual(try XCTUnwrap(engine.record(runId)).lines.count, before)

        now = now.addingTimeInterval(6)
        spawner.emit("plan accepted, 41 searches issued", channel: .standardOutput)
        let after = try XCTUnwrap(engine.record(runId)).lines
        XCTAssertEqual(after.count, before + 1)
        XCTAssertEqual(after.last?.text, "plan accepted, 41 searches issued")

        // And the line held by the throttle at the moment of death is never eaten.
        spawner.emit("fatal: the provider closed the connection", channel: .standardError)
        spawner.finish(ProcessExit(code: 1))
        let final = try XCTUnwrap(engine.record(runId)).lines.map(\.text)
        XCTAssertTrue(final.contains("fatal: the provider closed the connection"))
    }

    func testTheRawTranscriptKeepsEveryLineTheJournalThrewAway() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let transcript = RunTranscript(paths: storePaths)
        let dispatcher = RunDispatcher(
            engine: engine, spawner: spawner, transcript: transcript,
            probe: { [self] in probeCount += 1; return [status(RunnerCatalogue.claudeOpus, .ready)] },
            ambientEnvironment: ["PATH": "/usr/bin"],
            clock: { self.now }, progressInterval: 5, terminateGrace: 0
        )
        dispatcher.perform(actions)

        for index in 0..<50 { spawner.emit("searching \(index)", channel: .standardOutput) }
        spawner.finish(ProcessExit(code: 0))

        let text = try XCTUnwrap(transcript.read(runId: runId, memberId: "claudeOpus"))
        XCTAssertTrue(text.contains("searching 0"))
        XCTAssertTrue(text.contains("searching 49"))
        XCTAssertEqual(text.split(separator: "\n").count, 50)
    }

    func testAMemberAlreadyExecutingIsNotDispatchedTwice() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine)
        dispatcher.perform(actions)
        XCTAssertEqual(spawner.invocations.count, 1)

        // The same action replayed — a duplicated tick, a resumed run, a caller
        // that performed a list twice. Two children against one provider is a
        // second charge, not a second log line.
        dispatcher.perform([.dispatch(runId: runId, memberId: "claudeOpus")])
        XCTAssertEqual(spawner.invocations.count, 1)
    }

    func testASettlementThatHappensAfterPerformReturnedStillReachesTheCaller() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let delivered = DeliveredActions()
        let dispatcher = RunDispatcher(
            engine: engine, spawner: spawner, transcript: RunTranscript(paths: storePaths),
            probe: { [self] in probeCount += 1; return [status(RunnerCatalogue.claudeOpus, .ready)] },
            ambientEnvironment: ["PATH": "/usr/bin"],
            clock: { self.now }, progressInterval: 5, terminateGrace: 0,
            deliver: { delivered.append($0) }
        )
        dispatcher.perform(actions)

        spawner.emit("18 findings · 14 domains", channel: .standardOutput)
        spawner.finish(ProcessExit(code: 0))

        // A child exits on a background queue long after `perform` returned. The
        // "Report ready" notice has no return path, and a run that landed while
        // nobody was looking must still be able to say so.
        let notices = delivered.actions.compactMap { action -> RunNotice? in
            if case let .notify(_, notice) = action { return notice }
            return nil
        }
        XCTAssertEqual(notices.first?.kind, .landed)
        XCTAssertTrue(delivered.actions.contains { action in
            if case let .settled(id, state) = action { return id == runId && state == .done }
            return false
        })
    }

    // MARK: - Cancelling

    func testCancellingTerminatesTheGroupAndDoesNotFailTheRun() throws {
        let engine = makeEngine()
        let (runId, actions) = start(engine)
        let dispatcher = makeDispatcher(engine)
        dispatcher.perform(actions)
        XCTAssertTrue(dispatcher.isExecuting(runId: runId, memberId: "claudeOpus"))

        dispatcher.cancel(runId: runId)

        let child = try XCTUnwrap(spawner.children.first)
        XCTAssertEqual(child.groupTerminations, 1, "the group, not the bare parent")

        // The SIGTERM we sent arrives afterwards. It is ours, not the job's, and
        // reporting it would fail a run the person already stopped.
        spawner.finish(ProcessExit(code: nil, signalName: "SIGTERM"))
        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .cancelled)
        XCTAssertNotEqual(try member(engine, runId).failure, .transient)
    }
}

// MARK: - Fakes

final class FakeChild: SpawnedChild, @unchecked Sendable {
    let pid: Int32
    private let lock = NSLock()
    private var running = true
    private(set) var groupTerminations = 0

    init(pid: Int32) { self.pid = pid }

    var isRunning: Bool {
        lock.lock(); defer { lock.unlock() }
        return running
    }

    func terminateGroup(graceSeconds: TimeInterval) {
        lock.lock()
        groupTerminations += 1
        lock.unlock()
    }

    func reap() {
        lock.lock(); running = false; lock.unlock()
    }
}

final class FakeSpawner: ProcessSpawning, @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [(OutputChannel, String) -> Void] = []
    private var exits: [(ProcessExit) -> Void] = []

    private(set) var invocations: [RunnerInvocation] = []
    private(set) var children: [FakeChild] = []
    var throwOnSpawn: SpawnError?

    func spawn(
        _ invocation: RunnerInvocation,
        onLine: @escaping @Sendable (OutputChannel, String) -> Void,
        onExit: @escaping @Sendable (ProcessExit) -> Void
    ) throws -> SpawnedChild {
        lock.lock()
        invocations.append(invocation)
        let failure = throwOnSpawn
        lock.unlock()

        if let failure { throw failure }

        let child = FakeChild(pid: Int32(1000 + invocations.count))
        lock.lock()
        lines.append(onLine)
        exits.append(onExit)
        children.append(child)
        lock.unlock()
        return child
    }

    /// Feeds a line to the most recent child.
    func emit(_ line: String, channel: OutputChannel) {
        lock.lock()
        let handler = lines.last
        lock.unlock()
        handler?(channel, line)
    }

    /// Ends the most recent child.
    func finish(_ exit: ProcessExit) {
        lock.lock()
        let handler = exits.last
        children.last?.reap()
        lock.unlock()
        handler?(exit)
    }
}

final class DeliveredActions: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [EngineAction] = []

    func append(_ actions: [EngineAction]) {
        lock.lock(); stored += actions; lock.unlock()
    }

    var actions: [EngineAction] {
        lock.lock(); defer { lock.unlock() }
        return stored
    }
}
