import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The brief's first acceptance criterion, end to end, with nothing faked.
///
/// > *"A dispatched run spawns the selected runner and its output reaches the run
/// > store and the UI's terminal block."*
///
/// Every link in that sentence is exercised here against a real child process:
///
/// ```
/// RunEngine.start ▶ EngineAction.dispatch ▶ RunnerGuard ▶ posix_spawn
///   ▶ the child's stdout ▶ RunTranscript ▶ RunEngine.progressed ▶ journal
///   ▶ RunRecord.replay ▶ StatusWriter ▶ status.json ▶ StatusReader
///   ▶ StatusSnapshot.Run.lines — which is what `RunTerminalBlock` draws
/// ```
///
/// The runner is `/bin/echo`, which prints the argv it was handed. That is not a
/// convenience: it means this test also proves the effort and model flags the
/// descriptor carries survived all the way into a real process's arguments.
final class RunSpawnAcceptanceTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-acceptance-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testARealChildsOutputReachesTheStatusFileTheTerminalBlockReads() throws {
        let engine = RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths),
            inbox: IntentInbox(paths: paths),
            jitter: { _ in 0 },
            zoneOffset: 0
        )

        // `/bin/echo` standing in for `claude`, presented to the guard exactly as
        // `RunnerProbe` would present a real install: ready, resolved, identified.
        let probed = RunnerStatus(
            descriptor: RunnerCatalogue.claudeOpus,
            state: .ready,
            resolvedPath: URL(fileURLWithPath: "/bin/echo"),
            version: "claude code 2.1.226",
            identifiedBy: .versionString
        )

        let dispatcher = RunDispatcher(
            engine: engine,
            spawner: SystemProcessSpawner(),
            transcript: RunTranscript(paths: storePaths),
            probe: { [probed] },
            ambientEnvironment: ["PATH": "/usr/bin:/bin"]
        )

        let started = engine.start(RunEngine.StartRequest(
            intentId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            title: "Vector DB memory claims, vendor by vendor",
            question: "What do vendors claim about memory?",
            runnerLine: "claude · claude-opus-5 · effort high",
            targetName: "Studio Mac",
            originDeviceId: "dev-1",
            estimateLowCents: 100, estimateHighCents: 300,
            members: [(id: "claudeOpus", label: "claude-cli")]
        ))

        dispatcher.perform(started.actions)

        // The child is real, so the wait is real. Poll rather than sleep a fixed
        // interval: a fixed sleep is either flaky or slow, and usually both.
        let deadline = Date().addingTimeInterval(15)
        var record: RunRecord?
        while Date() < deadline {
            record = dispatcher.withEngine { $0.record(started.runId) }
            if record?.finishedAt != nil { break }
            usleep(20_000)
        }
        let settled = try XCTUnwrap(record, "the run never settled")
        XCTAssertNotNil(settled.finishedAt, "the child's exit never reached the engine")
        XCTAssertEqual(settled.members.first?.state, .done)

        // Publish, exactly as the engine's own writer does.
        try dispatcher.withEngine {
            try $0.publish(
                machine: StatusSnapshot.Machine(id: "dev-1", name: "Studio Mac", keyed: true),
                budgets: [], fleet: .empty, spendThisMonth: nil
            )
        }

        // Read it back through the type the shell uses, which has no write API.
        let load = StatusReader(paths: paths).load()
        let run = try XCTUnwrap(load.snapshot.runs.first { $0.id == started.runId })
        XCTAssertEqual(run.state, .done)

        // The child echoed its own argv, so this one assertion carries both
        // halves: the output made it to the block, and the effort and model flags
        // made it into a real process.
        let printed = run.lines.map(\.text).joined(separator: "\n")
        XCTAssertTrue(
            printed.contains("--effort high --model claude-opus-5 -p /dossier-report What do vendors claim about memory?"),
            "the terminal block never received the child's output. Lines were:\n\(printed)"
        )

        // And the raw transcript kept it too, in the run store beside the journal.
        let transcript = try XCTUnwrap(
            RunTranscript(paths: storePaths).read(runId: started.runId, memberId: "claudeOpus")
        )
        XCTAssertTrue(transcript.contains("--model claude-opus-5"))
    }

    /// The other half of the sentence: a run that is stopped kills what it started.
    ///
    /// The runner here is `/usr/bin/yes`, chosen because it accepts any argv and
    /// runs until it is killed — so this is a genuinely live child streaming real
    /// output, not a process that had already exited before the cancel arrived.
    /// The first version of this test used `/bin/sleep`, which rejects eve's `-p`
    /// and exits immediately; it passed, and proved nothing.
    ///
    /// The marker the assertions look for is `-p`, which is eve's own flag: macOS
    /// `yes` repeats only its FIRST argument, so what streams back is the head of
    /// the argv this dispatcher composed. That is a stronger check than a marker
    /// of our own choosing would have been — it is the argument reaching a real
    /// process and coming back out of it.
    func testStoppingARunKillsALiveChildAndDoesNotBlameTheJob() throws {
        let engine = RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths),
            inbox: IntentInbox(paths: paths),
            jitter: { _ in 0 },
            zoneOffset: 0
        )

        let probed = RunnerStatus(
            descriptor: RunnerCatalogue.eve,
            state: .ready,
            resolvedPath: URL(fileURLWithPath: "/usr/bin/yes"),
            version: "eve 1.0",
            identifiedBy: .versionString
        )
        let transcript = RunTranscript(paths: storePaths, maxBytes: 4096)
        let dispatcher = RunDispatcher(
            engine: engine,
            spawner: SystemProcessSpawner(),
            transcript: transcript,
            probe: { [probed] },
            ambientEnvironment: ["PATH": "/usr/bin:/bin"],
            terminateGrace: 1
        )

        let started = engine.start(RunEngine.StartRequest(
            intentId: "ffffffff-1111-2222-3333-444444444444",
            title: "A run somebody stops",
            question: "still working",
            runnerLine: "eve harness",
            targetName: "Studio Mac",
            originDeviceId: "dev-1",
            estimateLowCents: 0, estimateHighCents: 0,
            members: [(id: "eve", label: "eve")]
        ))
        dispatcher.perform(started.actions)

        // Wait for real output before stopping it. Without this the cancel can
        // land between `posix_spawn` and the child's first write, and the test
        // would be asserting against a process that never ran — which is exactly
        // how the previous version of it passed while proving nothing.
        //
        // And wait for the CEILING, not merely for the first bytes. The final
        // assertion is that the truncation notice survived the cancel, and
        // cancelling after `-p\n-p\n` raced the child against the scheduler for
        // the remaining 4 KiB: on a lightly loaded process the cancel won and the
        // notice was never written. That reproduced roughly one run in four once
        // an unrelated suite changed this process's timing, which is the tell
        // that it was a race rather than a regression — the assertion had a
        // precondition it never waited for.
        var streamed = false
        var truncated = false
        let alive = Date().addingTimeInterval(10)
        while Date() < alive {
            let text = transcript.read(runId: started.runId, memberId: "eve")
            if text?.hasPrefix("-p\n-p\n") == true { streamed = true }
            if text?.contains("transcript truncated") == true {
                truncated = true
                break
            }
            usleep(20_000)
        }
        XCTAssertTrue(streamed, "the child never streamed anything to the run store")
        XCTAssertTrue(truncated, "a firehose child should reach the ceiling")
        XCTAssertTrue(dispatcher.isExecuting(runId: started.runId, memberId: "eve"))

        dispatcher.cancel(runId: started.runId)

        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if !dispatcher.isExecuting(runId: started.runId, memberId: "eve") { break }
            usleep(20_000)
        }
        XCTAssertFalse(dispatcher.isExecuting(runId: started.runId, memberId: "eve"))

        let record = try XCTUnwrap(dispatcher.withEngine { $0.record(started.runId) })
        let now = Int(Date().timeIntervalSince1970 * 1000)
        XCTAssertEqual(record.decision(now: now).state, .cancelled)
        // A run the person stopped is `cancelled`, never `failed`: the SIGTERM was
        // ours, and reporting it as the job's failure would be blaming the job.
        XCTAssertNotEqual(record.members.first?.state, .failed)

        // And the raw output survived the cancel rather than being discarded with
        // the child.
        let kept = try XCTUnwrap(
            RunTranscript(paths: storePaths).read(runId: started.runId, memberId: "eve")
        )
        XCTAssertTrue(kept.hasPrefix("-p\n-p\n"), "the streamed argv is not in the transcript")
        XCTAssertTrue(kept.contains("transcript truncated"), "the ceiling notice did not survive the cancel")
    }
}
