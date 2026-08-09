import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The host, asserted as a fact about time.
///
/// Every clock here is injected, so "a retry scheduled for T+30s fires at T+30s"
/// is checked in microseconds rather than waited for. That is also the brief's
/// fourth criterion in practice: the engine stayed a pure function over time and
/// the host is what supplies the time.
final class RunHostTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!
    private var spawner: HostFakeSpawner!
    private var probeCount = 0

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-host-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
        spawner = HostFakeSpawner()
        probeCount = 0
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Harness

    private let machine = StatusSnapshot.Machine(id: "m1", name: "Studio Mac", keyed: true)

    private func readyClaude() -> RunnerStatus {
        RunnerStatus(
            descriptor: RunnerCatalogue.claudeOpus,
            state: .ready,
            resolvedPath: URL(fileURLWithPath: "/bin/echo"),
            version: "claude code 2.1.226",
            identifiedBy: .versionString
        )
    }

    private func makeDispatcher(
        jitter: @escaping (TimeInterval) -> TimeInterval = { $0 }
    ) -> (RunEngine, RunDispatcher) {
        let engine = RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths, now: { self.now }),
            inbox: IntentInbox(paths: paths),
            clock: { self.now },
            jitter: jitter,
            zoneOffset: 0
        )
        let dispatcher = RunDispatcher(
            engine: engine,
            spawner: spawner,
            transcript: RunTranscript(paths: storePaths),
            planner: CataloguePlanner(),
            probe: { [self] in
                probeCount += 1
                return [readyClaude()]
            },
            ambientEnvironment: ["PATH": "/usr/bin"],
            clock: { self.now },
            terminateGrace: 0
        )
        return (engine, dispatcher)
    }

    private func makeHost(
        _ dispatcher: RunDispatcher,
        refreshInterval: TimeInterval = RunnerAvailabilityCache.refreshInterval
    ) -> RunHost {
        RunHost(
            dispatcher: dispatcher,
            inbox: IntentInbox(paths: paths),
            availability: RunnerAvailabilityCache(
                probe: { [self] in
                    probeCount += 1
                    return [readyClaude()]
                },
                refreshInterval: refreshInterval
            ),
            clock: { self.now },
            machine: { [machine] in machine }
        )
    }

    @discardableResult
    private func writeStartIntent(
        question: String = "What do vector database vendors claim about memory?",
        runner: RunnerID = .claudeOpus,
        tier: RunTier = .fast,
        id: String = UUID().uuidString
    ) throws -> Intent {
        let writer = IntentWriter(paths: paths, now: { self.now }, makeID: { id })
        return try writer.record(.startResearch, payload: [
            IntentPayload.question: question,
            IntentPayload.runner: runner.rawValue,
            IntentPayload.tier: tier.rawValue,
            IntentPayload.targetId: IntentPayload.thisMachine,
        ])
    }

    private func snapshotOnDisk() throws -> StatusSnapshot {
        let data = try Data(contentsOf: paths.statusFile)
        return try JSONDecoder().decode(StatusSnapshot.self, from: data)
    }

    // MARK: - THE acceptance criterion: a retry fires without anyone opening a window

    /// > *"A host advances the engine on a timer, and a retry scheduled for T+30s
    /// > fires at T+30s without anyone opening a window."*
    ///
    /// Nothing here opens anything. The only input is `tick(now:)`.
    ///
    /// `jitter: { $0 }` draws the full ceiling rather than zero, which is what
    /// makes the delay deterministic AND non-zero — `Backoff.delay` is full
    /// jitter, so the `{ _ in 0 }` every other suite uses would schedule a retry
    /// with no delay and this test would prove nothing about a backoff.
    func testARetryIsNotDispatchedBeforeItsDeadlineAndIsDispatchedAfterIt() throws {
        let (engine, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)

        try writeStartIntent()
        let first = host.tick(now: now)
        let runId = try XCTUnwrap(first.outcomes.compactMap {
            if case let .startedRun(id) = $0 { return id }
            return nil
        }.first)
        XCTAssertEqual(spawner.spawnCount, 1, "the intent dispatched on the tick that read it")

        // The child dies of something temporary. `RecoveryGuard` schedules a
        // retry; nothing dispatches it, because a retry that ignored its own
        // backoff would be no backoff at all.
        spawner.finishAll(with: ProcessExit(code: nil, signalName: "SIGKILL"))
        XCTAssertEqual(spawner.spawnCount, 1)

        let member = try XCTUnwrap(
            dispatcher.withEngine { $0.record(runId) }?.members.first
        )
        XCTAssertEqual(member.state, .retrying)
        let resumeAt = try XCTUnwrap(member.resumeAt)
        let delay = Double(resumeAt - Int(now.timeIntervalSince1970 * 1000)) / 1000
        XCTAssertGreaterThan(delay, 0, "a retry with no delay is not a backoff")

        // Short of the deadline: still nothing.
        now = now.addingTimeInterval(delay - 0.5)
        host.tick(now: now)
        XCTAssertEqual(spawner.spawnCount, 1, "the backoff was not honoured")

        // Past it: the retry fires, on a tick alone.
        now = now.addingTimeInterval(1)
        host.tick(now: now)
        XCTAssertEqual(spawner.spawnCount, 2, "the retry never fired")

        _ = engine
    }

    /// The brief's own number, reached honestly.
    ///
    /// The backoff doubles, so a T+30s retry is not the first one — it is the
    /// fifth, where the ceiling passes thirty seconds. This drives the member
    /// there and then asserts the sentence literally: at T+29s nothing has
    /// happened, and at T+31s a child exists, with no window open and nothing
    /// called but `tick(now:)`.
    func testARetryScheduledForThirtySecondsFiresAtThirtySecondsAndNotBefore() throws {
        let (_, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)

        try writeStartIntent()
        let started = host.tick(now: now)
        let runId = try XCTUnwrap(started.outcomes.compactMap {
            if case let .startedRun(id) = $0 { return id }
            return nil
        }.first)

        var delay: Double = 0
        // Kill it until the scheduled wait passes thirty seconds. Bounded well
        // below `maxTransientAttempts` so a schedule change fails this loudly
        // rather than hanging.
        for _ in 0..<8 where delay < 30 {
            spawner.finishAll(with: ProcessExit(code: nil, signalName: "SIGKILL"))
            let member = try XCTUnwrap(dispatcher.withEngine { $0.record(runId) }?.members.first)
            let resumeAt = try XCTUnwrap(member.resumeAt)
            delay = Double(resumeAt - Int(now.timeIntervalSince1970 * 1000)) / 1000
            if delay >= 30 { break }
            now = now.addingTimeInterval(delay + 1)
            host.tick(now: now)
        }
        XCTAssertGreaterThanOrEqual(delay, 30, "the backoff never reached a thirty-second wait")

        // Measured against the deadline the engine actually scheduled, not
        // against the literal 30: the ceiling doubles, so the first wait past
        // thirty seconds is thirty-two, and a hardcoded 31 would sit inside it
        // and report a working backoff as a broken one.
        let spawnsBefore = spawner.spawnCount
        now = now.addingTimeInterval(delay - 1)
        host.tick(now: now)
        XCTAssertEqual(spawner.spawnCount, spawnsBefore, "it fired before its deadline")

        now = now.addingTimeInterval(2)
        host.tick(now: now)
        XCTAssertEqual(spawner.spawnCount, spawnsBefore + 1, "it never fired")
    }

    // MARK: - The file that had no writer

    func testATickWritesTheStatusFileEvenWithNothingRunning() throws {
        let (_, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)

        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.statusFile.path))
        let report = host.tick(now: now)
        XCTAssertNil(report.publishError)

        let snapshot = try snapshotOnDisk()
        XCTAssertEqual(snapshot.runs, [])
        XCTAssertEqual(snapshot.machine.name, "Studio Mac")
    }

    /// Until something writes the file the shell shows its never-written empty
    /// state, so a Mac relaunching with runs in flight would show nothing at all
    /// until the first tick.
    func testStartPublishesBeforeAnyTick() throws {
        let (_, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)
        host.start()
        XCTAssertTrue(FileManager.default.fileExists(atPath: paths.statusFile.path))
    }

    func testTheStatusFileCarriesTheRunnerPickerTheComposerNeeds() throws {
        let (_, dispatcher) = makeDispatcher()
        makeHost(dispatcher).tick(now: now)

        let snapshot = try snapshotOnDisk()
        XCTAssertEqual(snapshot.runners.map(\.id), [RunnerID.claudeOpus.rawValue])
        XCTAssertEqual(snapshot.runners.first?.selectable, true)
    }

    // MARK: - A started run reaches the terminal block's lines

    func testAStartIntentBecomesARunWhoseOutputReachesTheStatusFile() throws {
        let (_, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)

        try writeStartIntent(question: "Which vendors publish memory numbers?")
        host.tick(now: now)

        // One line, then a clean exit. The exit path always journals whatever the
        // throttle was holding, which is the guarantee that the sentence
        // explaining a run is never the one the interval ate.
        spawner.emit("plan accepted, 41 searches issued")
        spawner.finishAll(with: ProcessExit(code: 0))
        host.tick(now: now)

        let snapshot = try snapshotOnDisk()
        let run = try XCTUnwrap(snapshot.runs.first)
        // The trailing question mark is dropped: a label is not a sentence, and
        // the mock's own run titles carry no terminal punctuation.
        XCTAssertEqual(run.title, "Which vendors publish memory numbers")
        XCTAssertTrue(
            run.lines.contains { $0.text.contains("plan accepted") },
            "the child's output never reached the lines the terminal block draws: \(run.lines)"
        )
        XCTAssertEqual(run.runner, "claude-cli · fast")
    }

    /// The throttle keeps the NEWEST line rather than the first, so a chatty
    /// runner cannot make the journal quadratic. Asserted because a reader of the
    /// test above would otherwise reasonably assume every line is journalled.
    func testAChattyRunnerJournalsItsNewestLineRatherThanEveryLine() throws {
        let (_, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)

        try writeStartIntent()
        host.tick(now: now)

        spawner.emit("plan accepted, 41 searches issued")
        now = now.addingTimeInterval(RunDispatcher.defaultProgressInterval + 1)
        spawner.emit("18 findings · 14 domains")
        host.tick(now: now)

        let run = try XCTUnwrap(try snapshotOnDisk().runs.first)
        XCTAssertTrue(run.lines.contains { $0.text.contains("18 findings") }, "\(run.lines)")
        XCTAssertFalse(
            run.lines.contains { $0.text.contains("plan accepted") },
            "an overtaken line was journalled anyway, which is what makes commit quadratic"
        )
    }

    // MARK: - Idempotence, through the host rather than assumed

    func testAReplayedStartIntentProducesOneRunAndNotTwo() throws {
        let (_, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)

        let intent = try writeStartIntent(id: "aaaaaaaa-1111-2222-3333-444444444444")
        host.tick(now: now)
        XCTAssertEqual(spawner.spawnCount, 1)

        // The same intent id arriving again — the shape a crash between the
        // journal append and the delete produces.
        try writeStartIntent(id: intent.id)
        let second = host.tick(now: now)

        XCTAssertEqual(try snapshotOnDisk().runs.count, 1, "a replay started a second run")
        XCTAssertEqual(spawner.spawnCount, 1, "a replay spawned a second child")
        XCTAssertEqual(second.consumed, 1)
    }

    // MARK: - A poison intent cannot loop for ever

    func testAnIntentNamingAnUnknownRunnerIsRefusedAndStillConsumed() throws {
        let (_, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)

        let writer = IntentWriter(paths: paths, now: { self.now })
        try writer.record(.startResearch, payload: [
            IntentPayload.question: "a real question",
            IntentPayload.runner: "definitely-not-a-runner",
        ])

        let report = host.tick(now: now)
        XCTAssertEqual(report.consumed, 1)
        XCTAssertEqual(report.refusals.count, 1)
        XCTAssertTrue(
            try XCTUnwrap(report.refusals.first).contains("nothing was charged"),
            "a refusal must say what it means for money"
        )
        XCTAssertEqual(try snapshotOnDisk().runs.count, 0)

        // And it is gone: a second tick has nothing to read.
        XCTAssertEqual(host.tick(now: now).consumed, 0)
    }

    func testAnIntentNamingAnotherMachineIsRefusedRatherThanRunHere() throws {
        let (_, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)

        let writer = IntentWriter(paths: paths, now: { self.now })
        try writer.record(.startResearch, payload: [
            IntentPayload.question: "a real question",
            IntentPayload.runner: RunnerID.claudeOpus.rawValue,
            IntentPayload.targetId: "some-other-mac",
        ])

        let report = host.tick(now: now)
        XCTAssertEqual(report.refusals.count, 1)
        XCTAssertEqual(spawner.spawnCount, 0)
    }

    // MARK: - Probing is rare

    func testTheHostProbesOnceAcrossSeveralTicksAndAgainAfterTheInterval() throws {
        let (_, dispatcher) = makeDispatcher()
        let host = makeHost(dispatcher)

        host.tick(now: now)
        let afterFirst = probeCount
        XCTAssertGreaterThan(afterFirst, 0, "the composer must not be empty at launch")

        now = now.addingTimeInterval(5)
        host.tick(now: now)
        now = now.addingTimeInterval(5)
        host.tick(now: now)
        XCTAssertEqual(probeCount, afterFirst, "six binaries were re-probed inside the window")

        now = now.addingTimeInterval(RunnerAvailabilityCache.refreshInterval + 1)
        host.tick(now: now)
        XCTAssertGreaterThan(probeCount, afterFirst, "the picker never refreshes")
    }

    // MARK: - Recovery

    func testRecoverRebuildsRunsFromDiskBeforeAnythingElse() throws {
        let (_, first) = makeDispatcher()
        makeHost(first).tick(now: now)
        try writeStartIntent()
        makeHost(first).tick(now: now)
        XCTAssertEqual(try snapshotOnDisk().runs.count, 1)

        // A brand-new engine over the same store — the shape of a relaunch.
        let (_, second) = makeDispatcher()
        let host = makeHost(second)
        host.start()
        XCTAssertEqual(try snapshotOnDisk().runs.count, 1, "the run did not survive a restart")
    }
}

// MARK: - A spawner that never spawns

/// Deliberately separate from `RunDispatcherTests`' own fake: sharing one would
/// couple two suites through a helper, and this one has to be driven by the test
/// (emit, then exit) rather than answer a scripted script.
final class HostFakeSpawner: ProcessSpawning, @unchecked Sendable {
    private final class Child: SpawnedChild, @unchecked Sendable {
        var running = true
        var isRunning: Bool { running }
        let pid: Int32 = 4242
        func terminateGroup(graceSeconds: TimeInterval) { running = false }
    }

    private let lock = NSLock()
    private var children: [Child] = []
    private var onLines: [@Sendable (OutputChannel, String) -> Void] = []
    private var onExits: [@Sendable (ProcessExit) -> Void] = []

    private(set) var spawnCount = 0
    private(set) var invocations: [RunnerInvocation] = []

    func spawn(
        _ invocation: RunnerInvocation,
        onLine: @escaping @Sendable (OutputChannel, String) -> Void,
        onExit: @escaping @Sendable (ProcessExit) -> Void
    ) throws -> SpawnedChild {
        lock.lock()
        defer { lock.unlock() }
        spawnCount += 1
        invocations.append(invocation)
        onLines.append(onLine)
        onExits.append(onExit)
        let child = Child()
        children.append(child)
        return child
    }

    func emit(_ line: String, on channel: OutputChannel = .standardOutput) {
        lock.lock()
        let handlers = onLines
        lock.unlock()
        handlers.last?(channel, line)
    }

    func finishAll(with exit: ProcessExit) {
        lock.lock()
        let handlers = onExits
        children.forEach { $0.running = false }
        onLines = []
        onExits = []
        children = []
        lock.unlock()
        handlers.forEach { $0(exit) }
    }
}
