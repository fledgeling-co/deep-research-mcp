import XCTest
import AppCore
import DossierKit
@testable import DossierRunLifecycle

/// The run store and the engine.
///
/// The brief's defect is *"a run reporting 'completed' having lost work"*. These
/// tests are mostly about the ways that can happen: a crash between the append
/// and the act, a journal whose tail was cut mid-write, an intent replayed after
/// a restart, and a member that simply never came back.
final class RunStoreTests: XCTestCase {

    // MARK: - Harness

    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-run-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func makeEngine(
        jitter: @escaping (TimeInterval) -> TimeInterval = { _ in 0 }
    ) -> RunEngine {
        RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths, now: { self.now }),
            inbox: IntentInbox(paths: paths),
            clock: { self.now },
            jitter: jitter,
            // A fixed zone so the terminal block's timestamps are the same
            // wherever this suite runs.
            zoneOffset: 0
        )
    }

    private func advance(_ seconds: TimeInterval) {
        now = now.addingTimeInterval(seconds)
    }

    private func start(_ engine: RunEngine, members: [(id: String, label: String)] = [("m1", "gemini")])
        -> (runId: String, actions: [EngineAction]) {
        engine.start(RunEngine.StartRequest(
            intentId: "11111111-2222-3333-4444-555555555555",
            title: "Vector DB memory claims, vendor by vendor",
            question: "What do vector database vendors claim about memory?",
            runnerLine: "panel · gemini max + 4 free CLIs",
            targetName: "Studio Mac",
            originDeviceId: "d1",
            estimateLowCents: 300,
            estimateHighCents: 700,
            members: members
        ))
    }

    // MARK: - Path safety

    func testARunIdCannotEscapeTheStore() {
        // A run id becomes a path component. One arriving over the wire with
        // traversal in it would otherwise write a journal anywhere on disk.
        for bad in ["../escape", "a/b", "..", "", "run id", "run\u{0}id", String(repeating: "x", count: 129)] {
            XCTAssertFalse(RunStorePaths.isWellFormedRunId(bad), bad)
            XCTAssertNil(storePaths.directory(for: bad), bad)
            XCTAssertNil(storePaths.journal(for: bad), bad)
        }
        XCTAssertTrue(RunStorePaths.isWellFormedRunId("run_8fe3a686"))
    }

    func testTheJournalRefusesABadRunId() {
        let journal = RunJournal(paths: storePaths)
        XCTAssertThrowsError(
            try journal.append(RunEvent(seq: 1, at: 0, kind: .created), runId: "../escape")
        )
    }

    // MARK: - Journal integrity

    func testACleanJournalReplaysWhole() throws {
        let journal = RunJournal(paths: storePaths)
        for seq in 1...5 {
            try journal.append(
                RunEvent(seq: seq, at: 1000 * seq, kind: .memberProgress, memberId: "m1", detail: "step \(seq)"),
                runId: "run_a"
            )
        }
        let load = journal.load(runId: "run_a")
        XCTAssertEqual(load.integrity, .clean)
        XCTAssertEqual(load.events.count, 5)
        XCTAssertEqual(load.events.map(\.seq), [1, 2, 3, 4, 5])
    }

    func testATornFinalLineIsTheCrashShapeAndCostsOnlyThatLine() throws {
        // This is what a process killed mid-append leaves. The events before it
        // are sound and the run must resume from them rather than be abandoned.
        let journal = RunJournal(paths: storePaths)
        for seq in 1...3 {
            try journal.append(
                RunEvent(seq: seq, at: 1000 * seq, kind: .memberProgress, memberId: "m1"),
                runId: "run_a"
            )
        }
        let file = storePaths.journal(for: "run_a")!
        var data = try Data(contentsOf: file)
        data.append(contentsOf: Array(#"{"seq":4,"at":4000,"ki"#.utf8))
        try data.write(to: file)

        let load = journal.load(runId: "run_a")
        XCTAssertEqual(load.integrity, .truncatedTail)
        XCTAssertEqual(load.events.count, 3)
    }

    func testABadMiddleLineIsCorruptionAndIsReportedRatherThanSkipped() throws {
        // No interrupted append can produce this: a crash truncates the tail, it
        // does not corrupt a line and then write sound ones after it. Skipping it
        // silently would rebuild a run that never happened.
        let journal = RunJournal(paths: storePaths)
        try journal.append(RunEvent(seq: 1, at: 1000, kind: .created), runId: "run_a")
        let file = storePaths.journal(for: "run_a")!
        var text = try String(contentsOf: file, encoding: .utf8)
        text += "not json at all\n"
        text += #"{"seq":3,"at":3000,"kind":"memberDone","detail":""}"# + "\n"
        try text.write(to: file, atomically: true, encoding: .utf8)

        let load = journal.load(runId: "run_a")
        XCTAssertEqual(load.integrity, .corrupt(line: 2))
        XCTAssertFalse(load.integrity.isSound)
    }

    func testAMissingSequenceNumberIsReportedAsAGap() {
        let data = Data(
            (#"{"at":1,"detail":"","kind":"created","seq":1}"# + "\n"
             + #"{"at":2,"detail":"","kind":"memberDone","seq":3}"# + "\n").utf8
        )
        let load = RunJournal.replay(data)
        XCTAssertEqual(load.integrity, .gap(afterSeq: 1))
    }

    func testAnAbsentJournalIsACleanEmptyLoadRatherThanAnError() {
        // A run that has never been written is the normal first state; throwing
        // here would make the engine's start path a failure path.
        let load = RunJournal(paths: storePaths).load(runId: "run_never")
        XCTAssertEqual(load.integrity, .clean)
        XCTAssertTrue(load.events.isEmpty)
    }

    func testAnUnknownEventKindReplaysRatherThanThrowing() {
        // A journal written by a newer build must still replay: a run whose
        // history cannot be read is a run that has to be abandoned.
        let data = Data((#"{"at":1,"detail":"x","kind":"teleported","seq":1}"# + "\n").utf8)
        let load = RunJournal.replay(data)
        XCTAssertEqual(load.integrity, .clean)
        XCTAssertEqual(load.events.first?.kind, .memberProgress)
    }

    // MARK: - Replay into a record

    func testReplayRebuildsTheRunTheMocksDraw() {
        let events: [RunEvent] = [
            RunEvent(seq: 1, at: 0, kind: .created, detail: "run created", meta: .init(
                title: "Vector DB memory claims", question: "q",
                runnerLine: "panel · gemini max + 4 free CLIs", targetName: "Studio Mac",
                originDeviceId: "d1", estimateLowCents: 300, estimateHighCents: 700
            )),
            RunEvent(seq: 2, at: 0, kind: .memberAdded, memberId: "m1", detail: "gemini"),
            RunEvent(seq: 3, at: 0, kind: .memberAdded, memberId: "m2", detail: "codex-cli"),
            RunEvent(seq: 4, at: 0, kind: .memberDispatched, memberId: "m1", detail: "plan accepted"),
            RunEvent(seq: 5, at: 1000, kind: .memberDone, memberId: "m2", detail: "18 findings · 14 domains"),
        ]
        let record = RunRecord.replay(id: "run_a", events: events, offsetSeconds: 0)

        XCTAssertEqual(record.title, "Vector DB memory claims")
        XCTAssertEqual(record.estimateHighCents, 700)
        XCTAssertEqual(record.members.count, 2)
        XCTAssertEqual(record.members[0].state, .running)
        XCTAssertEqual(record.members[1].state, .done)
        XCTAssertEqual(record.decision(now: 1000).state, .running)
    }

    func testTheTerminalBlockKeepsATailRatherThanEveryEventEverEmitted() {
        // A 60-minute panel emits thousands of progress events and every one
        // would otherwise ride into status.json, which the shell re-reads on a
        // timer.
        let events = (1...(RunRecord.maxLines + 50)).map {
            RunEvent(seq: $0, at: $0 * 1000, kind: .memberProgress, memberId: "m1", detail: "step \($0)")
        }
        let record = RunRecord.replay(id: "run_a", events: events, offsetSeconds: 0)
        XCTAssertEqual(record.lines.count, RunRecord.maxLines)
        XCTAssertEqual(record.lines.last?.text, "step \(RunRecord.maxLines + 50)")
    }

    func testTheTerminalClockIsWallTimeInAStatedZone() {
        // The block is read by a person, so it must be their clock — but the zone
        // is a parameter, so this assertion does not depend on where it runs.
        XCTAssertEqual(RunRecord.clock(50_942_000, offsetSeconds: 0), "14:09:02")
        XCTAssertEqual(RunRecord.clock(50_942_000, offsetSeconds: 3600), "15:09:02")
        XCTAssertEqual(RunRecord.clock(0, offsetSeconds: -3600), "23:00:00")
    }

    // MARK: - Crash recovery

    func testAMemberDispatchedAndNeverHeardFromAgainDoesNotSettleDone() throws {
        // THE DEFECT THIS FEATURE EXISTS TO PREVENT, end to end through the store.
        let engine = makeEngine()
        let (runId, _) = start(engine, members: [("m1", "gemini"), ("m2", "codex-cli")])
        engine.dispatched(runId: runId, memberId: "m1", detail: "plan accepted")
        engine.dispatched(runId: runId, memberId: "m2", detail: "started")
        _ = engine.succeeded(runId: runId, memberId: "m2", detail: "18 findings")

        // m1 never reports. Simulate the engine dying and coming back.
        advance(RunLifecycle.stallWindow + 60)
        let revived = makeEngine()
        revived.recover()

        let record = try XCTUnwrap(revived.record(runId))
        let decision = record.decision(now: Int(now.timeIntervalSince1970 * 1000))
        XCTAssertEqual(decision.state, .stalled)
        XCTAssertEqual(decision.unsettled, ["m1"])
        XCTAssertNotEqual(decision.state, .done)
    }

    func testRecoveryRebuildsEverythingTheJournalKnows() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 700)
        engine.dispatched(runId: runId, memberId: "m1", detail: "plan accepted, 41 searches issued")

        let revived = makeEngine()
        let integrity = revived.recover()
        XCTAssertEqual(integrity[runId], .clean)

        let record = try XCTUnwrap(revived.record(runId))
        XCTAssertEqual(record.title, "Vector DB memory claims, vendor by vendor")
        XCTAssertEqual(record.committedCents, 700)
        XCTAssertTrue(record.members[0].spendCommitted)
        XCTAssertEqual(record.members[0].state, .running)
    }

    // MARK: - The money rule, through the store

    func testARestartedEngineStillRefusesToReDispatchAPaidJob() throws {
        // The point of journalling the commitment BEFORE the dispatch: after a
        // crash, the record still knows the provider was paid, so recovery
        // refuses to hand the job over again.
        let engine = makeEngine()
        let (runId, _) = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 700)
        engine.dispatched(runId: runId, memberId: "m1", detail: "accepted")

        let revived = makeEngine()
        revived.recover()

        let actions = revived.failed(
            runId: runId, memberId: "m1",
            evidence: FailureEvidence(stderr: "read ECONNRESET"),
            phase: .dispatching
        )

        let record = try XCTUnwrap(revived.record(runId))
        XCTAssertEqual(record.members[0].state, .failed)
        XCTAssertFalse(actions.contains { if case .dispatch = $0 { return true }; return false })
    }

    func testSpendCommittedIsReadFromTheJournalNotFromTheCaller() throws {
        // A caller that forgot to pass it would silently re-enable the branch
        // that buys a second report, so `failed` has no parameter for it.
        let engine = makeEngine()
        let (runId, _) = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 700)

        let actions = engine.failed(
            runId: runId, memberId: "m1",
            evidence: FailureEvidence(stderr: "boom"),
            phase: .dispatching
        )
        XCTAssertTrue(actions.contains { if case .settled = $0 { return true }; return false })
        XCTAssertEqual(engine.record(runId)?.members[0].state, .failed)
    }

    func testAnUnpaidTransientFailureRetriesRatherThanFails() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "started")

        _ = engine.failed(
            runId: runId, memberId: "m1",
            evidence: FailureEvidence(stderr: "Something went wrong (code 7)"),
            phase: .dispatching
        )

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.members[0].state, .retrying)
        XCTAssertEqual(record.members[0].attempt, 2)
        XCTAssertNil(record.finishedAt)
    }

    // MARK: - Backoff and parking through the tick

    func testARetryingMemberIsNotReDispatchedUntilItsDelayElapses() throws {
        let engine = makeEngine(jitter: { $0 })  // full ceiling, deterministic
        let (runId, _) = start(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "started")
        _ = engine.failed(
            runId: runId, memberId: "m1",
            evidence: FailureEvidence(stderr: "unknown trouble"),
            phase: .dispatching
        )

        XCTAssertTrue(engine.tick().isEmpty, "re-dispatched before the backoff elapsed")
        advance(RunLifecycle.backoffBase + 1)
        XCTAssertEqual(engine.tick(), [.dispatch(runId: runId, memberId: "m1")])
    }

    func testARateLimitedMemberParksAndComesBackWithoutBurningAnAttempt() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "started")
        _ = engine.failed(
            runId: runId, memberId: "m1",
            evidence: FailureEvidence(stderr: "Error: rate limit exceeded"),
            phase: .dispatching
        )

        var record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.members[0].state, .parked)
        XCTAssertEqual(record.members[0].attempt, 0, "a capacity failure must not consume an attempt")

        // And the run reads as retrying, not stalled, however long the park lasts.
        advance(RunLifecycle.stallWindow * 2)
        record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .retrying)
        XCTAssertEqual(engine.tick().first, .dispatch(runId: runId, memberId: "m1"))
    }

    // MARK: - Offline

    func testGoingOfflinePausesAndComingBackResumesWithNothingReCharged() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 700)
        engine.dispatched(runId: runId, memberId: "m1", detail: "started")

        engine.networkChanged(online: false)
        var record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .paused)
        let committedWhilePaused = record.committedCents

        // However long it stays down, a paused run never becomes stalled.
        advance(RunLifecycle.stallWindow * 3)
        record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .paused)
        XCTAssertTrue(engine.tick().isEmpty, "a paused run must not be dispatched")

        engine.networkChanged(online: true)
        record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(
            record.committedCents, committedWhilePaused,
            "resuming re-charged something — the mock says nothing is re-charged"
        )
        XCTAssertNotEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .failed)
    }

    // MARK: - Idempotence

    func testStartingTheSameIntentTwiceDoesNotStartTwoRuns() {
        let engine = makeEngine()
        let first = start(engine)
        let second = start(engine)

        XCTAssertEqual(first.runId, second.runId)
        XCTAssertTrue(second.actions.isEmpty, "a replayed intent dispatched again")
        XCTAssertEqual(engine.allRecords.count, 1)
        XCTAssertEqual(engine.record(first.runId)?.members.count, 1)
    }

    func testARunIdIsDerivedFromTheIntentSoAReplayIsANoOp() {
        let intent = Intent(id: "ABCD-1234", createdAt: 0, kind: .startResearch)
        let a = IntentInbox.runId(for: intent)
        let b = IntentInbox.runId(for: intent)
        XCTAssertEqual(a, b)
        XCTAssertTrue(RunStorePaths.isWellFormedRunId(a))
    }

    // MARK: - The intent inbox

    func testIntentsAreReadOldestFirst() throws {
        let writer = IntentWriter(paths: paths, now: { self.now })
        _ = try writer.record(.startResearch, payload: ["question": "first"])
        advance(1)
        _ = try writer.record(.stopRun, payload: ["runId": "r1"])

        let pending = IntentInbox(paths: paths).pending()
        XCTAssertEqual(pending.count, 2)
        XCTAssertEqual(pending[0].intent.kind, .startResearch)
        XCTAssertEqual(pending[1].intent.kind, .stopRun)
    }

    func testAnUnreadableIntentIsDroppedRatherThanRetriedForever() throws {
        try FileManager.default.createDirectory(at: paths.intentsDirectory, withIntermediateDirectories: true)
        let bad = paths.intentsDirectory.appendingPathComponent("1-bad.json")
        try Data("not json".utf8).write(to: bad)

        let inbox = IntentInbox(paths: paths)
        XCTAssertTrue(inbox.pending().isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: bad.path))
    }

    func testConsumingRefusesAnythingOutsideTheIntentsDirectory() throws {
        // The mirror of IntentWriter's own refusal: nothing here deletes a file
        // in the run store, whatever path it is handed.
        let journalPath = storePaths.journal(for: "run_a")!
        try FileManager.default.createDirectory(
            at: storePaths.directory(for: "run_a")!, withIntermediateDirectories: true
        )
        try Data("{}".utf8).write(to: journalPath)

        IntentInbox(paths: paths).consume(
            IntentInbox.PendingIntent(
                intent: Intent(createdAt: 0, kind: .stopRun), url: journalPath
            )
        )
        XCTAssertTrue(FileManager.default.fileExists(atPath: journalPath.path))
    }

    // MARK: - Publishing

    func testThePublishedStatusIsReadableByTheShellsOwnReader() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine, members: [("m1", "gemini"), ("m2", "codex-cli")])
        engine.dispatched(runId: runId, memberId: "m1", detail: "plan accepted, 41 searches issued")
        _ = engine.succeeded(runId: runId, memberId: "m2", detail: "18 findings · 14 domains")

        try engine.publish(
            machine: StatusSnapshot.Machine(id: "d1", name: "Studio Mac", keyed: true),
            budgets: [], fleet: .empty, spendThisMonth: nil
        )

        let load = StatusReader(paths: paths).load()
        XCTAssertEqual(load.outcome, .loaded)
        XCTAssertEqual(load.snapshot.runs.count, 1)

        let run = try XCTUnwrap(load.snapshot.runs.first)
        XCTAssertEqual(run.title, "Vector DB memory claims, vendor by vendor")
        XCTAssertEqual(run.state, .running)
        XCTAssertEqual(run.done, 1)
        XCTAssertEqual(run.running, 1)
        XCTAssertFalse(run.lines.isEmpty)
        XCTAssertEqual(run.costBand, .estimate(low: 3, high: 7))
    }

    func testAStalledRunRaisesTheMenuBarButARetryingOneDoesNot() throws {
        // "A retrying member is a warning, not a failure." A menu bar that
        // demanded attention every time a provider was busy would train a user
        // to ignore it.
        let engine = makeEngine()
        let (runId, _) = start(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "started")
        _ = engine.failed(
            runId: runId, memberId: "m1",
            evidence: FailureEvidence(stderr: "rate limit"),
            phase: .dispatching
        )
        var record = try XCTUnwrap(engine.record(runId))
        XCTAssertNil(RunProjection.attention(record, now: Int(now.timeIntervalSince1970 * 1000)))

        // A stalled one does.
        let stalledEngine = makeEngine()
        let (stalledId, _) = stalledEngine.start(RunEngine.StartRequest(
            intentId: "99999999-8888-7777-6666-555555555555", title: "Reddit sentiment",
            question: "q", runnerLine: "gemini · max", targetName: "Studio Mac",
            originDeviceId: "d1", estimateLowCents: 90, estimateHighCents: 90,
            members: [("m1", "gemini")]
        ))
        stalledEngine.dispatched(runId: stalledId, memberId: "m1", detail: "started")
        advance(RunLifecycle.stallWindow + 60)
        record = try XCTUnwrap(stalledEngine.record(stalledId))
        let attention = try XCTUnwrap(
            RunProjection.attention(record, now: Int(now.timeIntervalSince1970 * 1000))
        )
        XCTAssertEqual(attention.kind, .failure)
        XCTAssertTrue(attention.message.contains("stalled"))
    }

    func testAnOpenQuestionRaisesTheMenuBarAndHoldsDispatch() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine)
        let actions = engine.askQuestion(
            runId: runId, questionId: "q1",
            prompt: "What decision does this inform, and for whom?", ordinal: 2, total: 4
        )

        XCTAssertEqual(actions.count, 1)
        if case let .notify(_, notice) = actions[0] {
            XCTAssertEqual(notice.title, "One question before I spend")
        } else {
            XCTFail("expected a notify")
        }

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.openQuestion?.position, "Question 2 of 4")
        XCTAssertEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .awaitingAnswer)
        // Nothing dispatches while the interview is open: the mock's chip says
        // "Free · nothing has spent yet", which is only true if nothing started.
        XCTAssertTrue(engine.tick().isEmpty)

        _ = engine.answerQuestion(runId: runId, answeredByDeviceId: "d2")
        XCTAssertNil(engine.record(runId)?.openQuestion)
        XCTAssertEqual(engine.tick(), [.dispatch(runId: runId, memberId: "m1")])
    }

    // MARK: - Projection

    func testTheProjectionCarriesNoPercentage() throws {
        // DESIGN.md §5, checked at the surface the shell actually reads.
        let engine = makeEngine()
        let (runId, _) = start(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "started")
        try engine.publish(
            machine: .unknown, budgets: [], fleet: .empty, spendThisMonth: nil
        )
        let json = try String(contentsOf: paths.statusFile, encoding: .utf8).lowercased()
        for forbidden in ["percent", "\"progress\"", "fraction"] {
            XCTAssertFalse(json.contains(forbidden), "status.json carries \(forbidden)")
        }
    }

    func testACostBandIsBothEndsOrNeitherAndNeverAQuote() {
        let free = RunRecord(id: "r", estimateLowCents: 0, estimateHighCents: 0)
        XCTAssertEqual(RunProjection.run(free, now: 0).costBand, .free)

        let banded = RunRecord(id: "r", estimateLowCents: 300, estimateHighCents: 700)
        XCTAssertEqual(RunProjection.run(banded, now: 0).costBand, .estimate(low: 3, high: 7))
    }

    func testTheTwoLivenessAnswersDifferExactlyOnPaused() {
        // Documented in RunProjection, asserted here so the difference stays a
        // decision rather than becoming a coincidence.
        for state in DossierKit.RunState.allCases {
            let shell = RunProjection.shellState(state)
            if state == .paused {
                XCTAssertTrue(RunProjection.enginePursues(state))
                XCTAssertFalse(RunProjection.shellShowsAsRunning(shell))
            } else {
                XCTAssertEqual(
                    RunProjection.enginePursues(state),
                    RunProjection.shellShowsAsRunning(shell),
                    "\(state) disagrees for a reason nobody has written down"
                )
            }
        }
    }

    func testEveryEngineStateProjectsToADistinctShellState() {
        // A total mapping with no default branch. Asserted so that adding an
        // engine state and projecting it onto an existing one is a visible change.
        let projected = DossierKit.RunState.allCases.map(RunProjection.shellState)
        XCTAssertEqual(Set(projected).count, DossierKit.RunState.allCases.count)
        XCTAssertFalse(projected.contains(.unrecognised))
    }

    // MARK: - Cancelling

    func testStoppingARunSettlesItCancelledEvenWithAMemberStillRunning() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine)
        engine.dispatched(runId: runId, memberId: "m1", detail: "started")

        let actions = engine.cancel(runId: runId)
        XCTAssertTrue(actions.contains(.settled(runId: runId, state: .cancelled)))
        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertNotNil(record.finishedAt)
        XCTAssertEqual(record.decision(now: Int(now.timeIntervalSince1970 * 1000)).state, .cancelled)
    }

    func testARunSettlesOnceRatherThanOnEveryTick() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine)
        _ = engine.succeeded(runId: runId, memberId: "m1", detail: "done")

        let first = engine.tick()
        let second = engine.tick()
        XCTAssertTrue(first.isEmpty, "the run already settled when its last member finished")
        XCTAssertTrue(second.isEmpty)

        let settledEvents = RunJournal(paths: storePaths)
            .load(runId: runId).events.filter { $0.kind == .settled }
        XCTAssertEqual(settledEvents.count, 1, "settled more than once")
    }

    func testAFinishedRunNotifiesWithTheReportReadyCopy() throws {
        let engine = makeEngine()
        let (runId, _) = start(engine)
        let actions = engine.succeeded(runId: runId, memberId: "m1", detail: "done")

        let notice = actions.compactMap { action -> RunNotice? in
            if case let .notify(_, notice) = action { return notice }
            return nil
        }.first
        XCTAssertEqual(notice?.kind, .landed)
        XCTAssertEqual(notice?.title, "Report ready — Vector DB memory claims, vendor by vendor")
    }
}
