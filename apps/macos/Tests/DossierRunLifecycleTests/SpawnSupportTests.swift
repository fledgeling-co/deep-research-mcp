import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The three small pieces the dispatcher stands on: the bounded transcript, the
/// refusal bridge, and the clock pair that notices a Mac slept.
final class SpawnSupportTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-spawn-support-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - The transcript

    func testLinesAreWrittenAndReadBack() throws {
        let transcript = RunTranscript(paths: storePaths)
        transcript.append("plan accepted, 41 searches issued", channel: .standardOutput,
                          runId: "run_abc", memberId: "m1")
        transcript.append("warning: retrying upstream", channel: .standardError,
                          runId: "run_abc", memberId: "m1")
        transcript.finish(runId: "run_abc", memberId: "m1")

        let text = try XCTUnwrap(transcript.read(runId: "run_abc", memberId: "m1"))
        XCTAssertEqual(
            text,
            "plan accepted, 41 searches issued\n[stderr] warning: retrying upstream\n"
        )
    }

    func testAMalformedMemberIdWritesNothingAnywhere() throws {
        let transcript = RunTranscript(paths: storePaths)
        XCTAssertNil(transcript.url(runId: "run_abc", memberId: "../../escape"))
        transcript.append("should not land", channel: .standardOutput,
                          runId: "run_abc", memberId: "../../escape")

        // Nothing outside the store, and nothing inside it either.
        let escaped = root.appendingPathComponent("escape.log")
        XCTAssertFalse(FileManager.default.fileExists(atPath: escaped.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: storePaths.root.path))
    }

    func testTheTranscriptCapsAndSaysItCapped() throws {
        let transcript = RunTranscript(paths: storePaths, maxBytes: 200)
        for index in 0..<50 {
            transcript.append(String(repeating: "x", count: 20) + "\(index)",
                              channel: .standardOutput, runId: "run_abc", memberId: "m1")
        }
        transcript.finish(runId: "run_abc", memberId: "m1")

        let text = try XCTUnwrap(transcript.read(runId: "run_abc", memberId: "m1"))
        XCTAssertTrue(text.contains("transcript truncated"))
        // The cap is a cap: the notice is allowed past it, the content is not.
        XCTAssertLessThan(text.utf8.count, 400)
        XCTAssertFalse(text.contains("xxxxxxxxxxxxxxxxxxxx49"))
    }

    func testAReopenedTranscriptAppendsRatherThanTruncating() throws {
        let first = RunTranscript(paths: storePaths)
        first.append("attempt 1", channel: .standardOutput, runId: "run_abc", memberId: "m1")
        first.finish(runId: "run_abc", memberId: "m1")

        let second = RunTranscript(paths: storePaths)
        second.append("attempt 2", channel: .standardOutput, runId: "run_abc", memberId: "m1")
        second.finish(runId: "run_abc", memberId: "m1")

        let text = try XCTUnwrap(second.read(runId: "run_abc", memberId: "m1"))
        XCTAssertEqual(text, "attempt 1\nattempt 2\n")
    }

    // MARK: - The refusal bridge

    func testEveryRefusalStateMapsAsTheTableSays() {
        XCTAssertEqual(RefusalBridge.classify(.absent), .permanent)
        XCTAssertEqual(RefusalBridge.classify(.presentUnauthed), .permanent)
        XCTAssertEqual(
            RefusalBridge.classify(.ambiguous(.versionDoesNotIdentify(reported: "2026.07.17-3e2a980"))),
            .permanent
        )
        XCTAssertEqual(RefusalBridge.classify(.ambiguous(.versionProbeFailed("exited 127"))), .permanent)
    }

    /// The row the table exists for.
    ///
    /// `RunnerStatus.detail` tells the user a timed-out probe is "usually a busy
    /// machine rather than a broken install". Classifying it permanently would
    /// contradict the sentence the product shows them.
    func testAProbeThatTimedOutStaysTransient() {
        XCTAssertEqual(
            RefusalBridge.classify(.ambiguous(.versionProbeTimedOut(milliseconds: 4_000))),
            .transient
        )
    }

    func testATimedOutRefusalRetriesWhereAnAbsentBinaryDoesNot() {
        let timedOut = RecoveryGuard.decide(
            failure: RefusalBridge.classify(.ambiguous(.versionProbeTimedOut(milliseconds: 4_000))),
            phase: .dispatching, spendCommitted: false, transientAttemptsUsed: 0,
            now: now, jitter: { _ in 0 }
        )
        XCTAssertTrue(timedOut.isRetry)

        let absent = RecoveryGuard.decide(
            failure: RefusalBridge.classify(.absent),
            phase: .dispatching, spendCommitted: false, transientAttemptsUsed: 0,
            now: now, jitter: { _ in 0 }
        )
        guard case .fail = absent else { return XCTFail("an absent binary should not retry") }
    }

    // MARK: - Sleep

    func testTheFirstObservationEstablishesABaselineAndReportsNothing() {
        let detector = SleepDetector()
        XCTAssertNil(detector.observe(now: now, uptime: 100))
    }

    func testAWallJumpWithNoUptimeJumpIsASleep() throws {
        let detector = SleepDetector()
        _ = detector.observe(now: now, uptime: 100)

        // Four hours of wall clock, two seconds of uptime: the Mac was asleep.
        let slept = try XCTUnwrap(
            detector.observe(now: now.addingTimeInterval(4 * 3600), uptime: 102)
        )
        XCTAssertEqual(slept, 4 * 3600 - 2, accuracy: 1)
    }

    func testOrdinaryJitterIsNotMistakenForSleep() {
        let detector = SleepDetector()
        _ = detector.observe(now: now, uptime: 100)
        // Five seconds of wall clock against three of uptime — a busy machine,
        // not a sleeping one.
        XCTAssertNil(detector.observe(now: now.addingTimeInterval(5), uptime: 103))
    }

    func testAClockMovingBackwardsIsNotASleep() {
        let detector = SleepDetector()
        _ = detector.observe(now: now, uptime: 100)
        XCTAssertNil(detector.observe(now: now.addingTimeInterval(-3600), uptime: 105))
    }

    // MARK: - What waking does to a run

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

    private func startRun(_ engine: RunEngine) -> String {
        engine.start(RunEngine.StartRequest(
            intentId: "11111111-2222-3333-4444-555555555555",
            title: "Vector DB memory claims, vendor by vendor",
            question: "What do vector database vendors claim about memory?",
            runnerLine: "claude · claude-opus-5 · effort high",
            targetName: "Studio Mac",
            originDeviceId: "dev-1",
            estimateLowCents: 100, estimateHighCents: 300,
            members: [(id: "m1", label: "claude-cli")]
        )).runId
    }

    /// The whole point of §3.6: without this, an eight-hour sleep settles every
    /// live run `stalled`.
    func testWakingRestartsTheStallWindowRatherThanLosingTheRun() throws {
        let engine = makeEngine()
        let runId = startRun(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "running")

        // Eight hours asleep. Well past the fifteen-minute stall window.
        now = now.addingTimeInterval(8 * 3600)
        engine.machineWoke(after: 8 * 3600)

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .running)
        XCTAssertTrue(
            record.lines.contains { $0.text.contains("this Mac slept for 8h 00m") },
            "the terminal block should say what happened, in the run's own output"
        )
    }

    func testWithoutTheWakeThatSameRunWouldHaveStalled() throws {
        let engine = makeEngine()
        let runId = startRun(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "running")

        now = now.addingTimeInterval(8 * 3600)

        // The negative control. If this asserted `.running` too, the test above
        // would prove nothing.
        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .stalled)
    }

    func testWakingDoesNotUnFinishASettledRun() throws {
        let engine = makeEngine()
        let runId = startRun(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "running")
        _ = engine.succeeded(runId: runId, memberId: "m1", detail: "18 findings · 14 domains")

        let before = try XCTUnwrap(engine.record(runId)).lastSeq
        engine.machineWoke(after: 8 * 3600)
        XCTAssertEqual(try XCTUnwrap(engine.record(runId)).lastSeq, before)
    }

    func testWakingAnOfflineRunLeavesItPaused() throws {
        let engine = makeEngine()
        let runId = startRun(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "running")
        engine.networkChanged(online: false)

        engine.machineWoke(after: 3_600)

        // `commit` preserves the record's own offline flag across a rebuild, so a
        // `.resumed` event written for a sleep cannot silently reconnect a
        // machine that is still offline.
        XCTAssertTrue(try XCTUnwrap(engine.record(runId)).offline)
    }
}
