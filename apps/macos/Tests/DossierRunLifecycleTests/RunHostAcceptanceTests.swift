import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The first end-to-end path in this product, with nothing faked.
///
/// > *"Starting a run from the composer reaches a spawned child and its output
/// > reaches the terminal block."*
///
/// Every link in that sentence is exercised against a real process:
///
/// ```
/// ComposerModel.payload ▶ IntentWriter ▶ a real intent file on disk
///   ▶ RunHost.tick ▶ IntentRouter ▶ StartRequestFactory ▶ RunEngine.start
///   ▶ RunDispatcher ▶ RunnerGuard ▶ posix_spawn(/bin/echo)
///   ▶ the child's stdout ▶ RunTranscript ▶ RunEngine.progressed ▶ journal
///   ▶ RunRecord.replay ▶ StatusWriter ▶ status.json ▶ StatusReader
///   ▶ StatusSnapshot.Run.lines — which is what `RunTerminalBlock` draws
/// ```
///
/// The runner is `/bin/echo`, which prints the argv it was handed. That is not a
/// convenience: it means the assertion at the end — that the **question a person
/// typed into the composer** comes back out — is proof that the payload survived
/// a JSON file, a router, a factory, an argv and a real process, rather than
/// proof that a string was copied between two objects.
final class RunHostAcceptanceTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-host-acceptance-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testTheComposersQuestionReachesARealChildAndComesBackInTheTerminalBlocksLines() throws {
        let question = "What do vector database vendors claim about memory at 10 million vectors?"

        // 1. The composer, from a status file that says Claude is ready — the
        //    shape `RunnerProjection` publishes.
        let published = RunnerProjection.option(for: RunnerStatus(
            descriptor: RunnerCatalogue.claudeOpus,
            state: .ready,
            resolvedPath: URL(fileURLWithPath: "/bin/echo"),
            version: "claude code 2.1.226",
            identifiedBy: .versionString
        ))
        let composer = ComposerModel(
            snapshot: StatusSnapshot(
                machine: .init(id: "m1", name: "Studio Mac", keyed: true),
                runners: [published]
            ),
            question: question,
            runnerId: RunnerID.claudeOpus.rawValue,
            tier: .fast
        )
        let payload = try XCTUnwrap(composer.payload, "the composer refused a valid question")

        // 2. The shell writes an intent file and does nothing else. This is the
        //    whole of what a press on `Start research` does.
        try IntentWriter(paths: paths).record(.startResearch, payload: payload)

        // 3. The host, with the REAL spawner and the real guard.
        let engine = RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths),
            inbox: IntentInbox(paths: paths),
            jitter: { _ in 0 },
            zoneOffset: 0
        )
        let dispatcher = RunDispatcher(
            engine: engine,
            spawner: SystemProcessSpawner(),
            transcript: RunTranscript(paths: storePaths),
            planner: CataloguePlanner(),
            // `/bin/echo` presented exactly as `RunnerProbe` would present a real
            // install: ready, resolved, identified by its version string.
            probe: { [
                RunnerStatus(
                    descriptor: RunnerCatalogue.claudeOpus,
                    state: .ready,
                    resolvedPath: URL(fileURLWithPath: "/bin/echo"),
                    version: "claude code 2.1.226",
                    identifiedBy: .versionString
                ),
            ] },
            ambientEnvironment: ["PATH": "/usr/bin:/bin"],
            // Zero, so the child's one line is journalled rather than waiting five
            // seconds for a throttle window that this test would then have to sleep
            // through. The throttle itself is asserted in `RunHostTests`.
            progressInterval: 0,
            terminateGrace: 0
        )
        let host = RunHost(
            dispatcher: dispatcher,
            inbox: IntentInbox(paths: paths),
            availability: RunnerAvailabilityCache(probe: { [] }),
            machine: { StatusSnapshot.Machine(id: "m1", name: "Studio Mac", keyed: true) }
        )

        let report = host.start(); _ = report
        let first = host.tick()
        XCTAssertEqual(first.consumed, 1, "the intent file was not read")
        XCTAssertTrue(first.refusals.isEmpty, "\(first.refusals)")

        let runId = try XCTUnwrap(first.outcomes.compactMap {
            if case let .startedRun(id) = $0 { return id }
            return nil
        }.first)

        // 4. Wait for the real child to exit and be reaped, then tick so the
        //    status file carries what it said. Polled rather than slept: a fixed
        //    sleep is how a test becomes flaky on a loaded machine.
        let deadline = Date().addingTimeInterval(10)
        var snapshot = StatusSnapshot.empty
        while Date() < deadline {
            host.tick()
            snapshot = try readStatus()
            if snapshot.runs.first?.lines.contains(where: { $0.text.contains("--effort") }) == true { break }
            usleep(20_000)
        }

        // 5. What `RunTerminalBlock` draws.
        let run = try XCTUnwrap(snapshot.runs.first, "no run reached the status file")
        XCTAssertEqual(run.id, runId)
        let block = run.lines.map(\.text).joined(separator: "\n")

        XCTAssertTrue(
            block.contains(question),
            "the composer's question never came back out of a real process:\n\(block)"
        )
        // And the descriptor's own flags survived into the argv of that process.
        XCTAssertTrue(block.contains("--effort high"), block)
        XCTAssertTrue(block.contains("--model claude-opus-5"), block)
        XCTAssertTrue(block.contains(RunnerJob.skillCommand), "the skill was not invoked: \(block)")

        // 6. And the raw transcript kept the same thing, capped and on disk.
        let transcript = try XCTUnwrap(
            RunTranscript(paths: storePaths).read(runId: runId, memberId: RunnerID.claudeOpus.rawValue)
        )
        XCTAssertTrue(transcript.contains(question))
    }

    /// The composer's own promise, checked at the far end: a subscription CLI
    /// commits nothing. The band said `$0` before the press, and the run created
    /// by that press carries `$0` in the journal.
    func testASubscriptionRunnersRunCarriesNoCommittedEstimate() throws {
        let published = RunnerProjection.option(for: RunnerStatus(
            descriptor: RunnerCatalogue.claudeOpus,
            state: .ready,
            resolvedPath: URL(fileURLWithPath: "/bin/echo"),
            version: "claude code 2.1.226",
            identifiedBy: .versionString
        ))
        let composer = ComposerModel(
            snapshot: StatusSnapshot(
                machine: .init(id: "m1", name: "Studio Mac", keyed: true),
                runners: [published]
            ),
            question: "anything at all",
            runnerId: RunnerID.claudeOpus.rawValue,
            tier: .max
        )
        XCTAssertEqual(composer.estimate, .free, "the card promised something else")

        switch StartRequestFactory.make(
            from: try XCTUnwrap(composer.payload),
            intentId: "aaaa-bbbb",
            machine: .init(id: "m1", name: "Studio Mac", keyed: true)
        ) {
        case let .success(request):
            XCTAssertEqual(request.estimateLowCents, 0)
            XCTAssertEqual(request.estimateHighCents, 0)
        case let .failure(refusal):
            XCTFail(refusal.message)
        }
    }

    /// The whole of `DOS-spend-commit`, end to end, through a real process.
    ///
    /// The brief's requirement is that the estimate committed is *"the one the
    /// composer's 'Before you spend' card showed"*. This asserts exactly that
    /// identity across the entire path — the card is computed from a status file,
    /// the press writes a JSON intent, the host reads it, and a real child is
    /// spawned — and then reads the committed figure back out of the journal.
    ///
    /// `codex` rather than Claude because it is `.unconfirmed`, and
    /// `ResearchEstimate` gives an unconfirmed runner the tier band rather than
    /// `$0`. So the number under test is a real one. (The binary is `/bin/echo`;
    /// nothing invokes anything.)
    func testTheCardsBandIsTheFigureThatReachesTheJournal() throws {
        let probed = RunnerStatus(
            descriptor: RunnerCatalogue.codex,
            state: .ready,
            resolvedPath: URL(fileURLWithPath: "/bin/echo"),
            version: "codex-cli 0.4.0",
            identifiedBy: .versionString
        )
        let composer = ComposerModel(
            snapshot: StatusSnapshot(
                machine: .init(id: "m1", name: "Studio Mac", keyed: true),
                runners: [RunnerProjection.option(for: probed)]
            ),
            question: "What do vector database vendors claim about memory?",
            runnerId: RunnerID.codex.rawValue,
            tier: .max
        )

        // What the person is shown before they press anything.
        guard case let .range(_, cardHigh) = try XCTUnwrap(composer.estimate) else {
            return XCTFail("an unconfirmed runner must show a band, not $0")
        }
        let cardHighCents = Money.centsFromUsd((cardHigh as NSDecimalNumber).doubleValue)
        XCTAssertGreaterThan(cardHighCents, 0)

        try IntentWriter(paths: paths).record(
            .startResearch, payload: try XCTUnwrap(composer.payload)
        )

        let engine = RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths),
            inbox: IntentInbox(paths: paths),
            jitter: { _ in 0 },
            zoneOffset: 0
        )
        let host = RunHost(
            dispatcher: RunDispatcher(
                engine: engine,
                spawner: SystemProcessSpawner(),
                transcript: RunTranscript(paths: storePaths),
                planner: CataloguePlanner(),
                probe: { [probed] },
                ambientEnvironment: ["PATH": "/usr/bin:/bin"],
                progressInterval: 0,
                terminateGrace: 0
            ),
            inbox: IntentInbox(paths: paths),
            availability: RunnerAvailabilityCache(probe: { [] }),
            machine: { StatusSnapshot.Machine(id: "m1", name: "Studio Mac", keyed: true) }
        )

        host.start()
        let first = host.tick()
        XCTAssertTrue(first.refusals.isEmpty, "\(first.refusals)")
        let runId = try XCTUnwrap(first.outcomes.compactMap {
            if case let .startedRun(id) = $0 { return id }
            return nil
        }.first)

        // The identity the brief asks for, at the far end of a real spawn.
        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(
            record.committedCents, cardHighCents,
            "the ledger and the card disagree about the same run"
        )
        XCTAssertEqual(record.members[0].committedCents, cardHighCents)

        // And it was durable BEFORE the child existed, which is the property the
        // whole ordering argument rests on.
        let events = RunJournal(paths: storePaths).load(runId: runId).events
        let committed = try XCTUnwrap(events.firstIndex { $0.kind == .spendCommitted })
        let dispatched = try XCTUnwrap(events.firstIndex { $0.kind == .memberDispatched })
        XCTAssertLessThan(committed, dispatched)
        XCTAssertEqual(events[committed].cents, cardHighCents)
    }

    private func readStatus() throws -> StatusSnapshot {
        guard FileManager.default.fileExists(atPath: paths.statusFile.path) else { return .empty }
        return try JSONDecoder().decode(StatusSnapshot.self, from: Data(contentsOf: paths.statusFile))
    }
}
