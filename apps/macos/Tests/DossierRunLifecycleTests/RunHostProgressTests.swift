import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The host reporting forward progress, driven end to end with no network.
///
/// `POST /v1/runs/:id/progress` shipped with no caller and this is the caller.
/// Everything below is asserted through `tick(now:)` alone — the same discipline
/// `RunHostTests` uses for retries — because the whole claim of this feature is
/// that a run advancing is a thing the *host* notices, not a thing a screen does.
final class RunHostProgressTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!
    private var spawner: HostFakeSpawner!
    private var transport: RecordingProgressTransport!

    private let endpoint = URL(string: "https://app.dossier.fledgeling.app")!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-progress-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
        spawner = HostFakeSpawner()
        transport = RecordingProgressTransport()
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Harness

    private func readyClaude() -> RunnerStatus {
        RunnerStatus(
            descriptor: RunnerCatalogue.claudeOpus,
            state: .ready,
            resolvedPath: URL(fileURLWithPath: "/bin/echo"),
            version: "claude code 2.1.226",
            identifiedBy: .versionString
        )
    }

    private func makeDispatcher() -> RunDispatcher {
        RunDispatcher(
            engine: RunEngine(
                journal: RunJournal(paths: storePaths),
                writer: StatusWriter(paths: paths, now: { self.now }),
                inbox: IntentInbox(paths: paths),
                clock: { self.now },
                jitter: { $0 },
                zoneOffset: 0
            ),
            spawner: spawner,
            transcript: RunTranscript(paths: storePaths),
            planner: CataloguePlanner(),
            probe: { [self] in [readyClaude()] },
            ambientEnvironment: ["PATH": "/usr/bin"],
            clock: { self.now },
            terminateGrace: 0
        )
    }

    private func makeReporter(
        credential: String? = "device-credential",
        endpoint: URL? = nil
    ) -> RunProgressReporter {
        let resolved = endpoint ?? self.endpoint
        return RunProgressReporter(
            endpoint: { endpoint == nil ? resolved : endpoint },
            credential: DeviceCredential.stub(credential),
            transport: transport
        )
    }

    private func makeHost(
        _ dispatcher: RunDispatcher,
        progress: RunProgressReporter?
    ) -> RunHost {
        RunHost(
            dispatcher: dispatcher,
            inbox: IntentInbox(paths: paths),
            availability: RunnerAvailabilityCache(probe: { [self] in [readyClaude()] }),
            clock: { self.now },
            machine: { StatusSnapshot.Machine(id: "m1", name: "Studio Mac", keyed: true) },
            progress: progress
        )
    }

    @discardableResult
    private func writeStartIntent(id: String = UUID().uuidString) throws -> Intent {
        try IntentWriter(paths: paths, now: { self.now }, makeID: { id }).record(
            .startResearch,
            payload: [
                IntentPayload.question: "What do vector database vendors claim about memory?",
                IntentPayload.runner: RunnerID.claudeOpus.rawValue,
                IntentPayload.tier: RunTier.fast.rawValue,
                IntentPayload.targetId: IntentPayload.thisMachine,
            ]
        )
    }

    private func tick(_ host: RunHost, advancing seconds: TimeInterval = 0) -> RunHost.TickReport {
        if seconds > 0 { now = now.addingTimeInterval(seconds) }
        return host.tick(now: now)
    }

    // MARK: - The caller exists

    func testAMemberReachingRunningIsReportedOnTheTickThatDispatchedIt() throws {
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        let report = tick(host)

        XCTAssertEqual(report.progressReportsSent, 1)
        XCTAssertEqual(report.progressReportsSuppressed, [])
        XCTAssertEqual(report.progressReportErrors, [])

        let sent = try XCTUnwrap(transport.reports.first)
        XCTAssertEqual(sent.members.map(\.id), [RunnerID.claudeOpus.rawValue])
        XCTAssertEqual(sent.members.first?.state, .running)
        XCTAssertEqual(transport.endpoints.first, endpoint)
        XCTAssertEqual(transport.credentials.first, "device-credential")
    }

    func testAQuietTickReportsNothing() throws {
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        XCTAssertEqual(tick(host).progressReportsSent, 1)

        for _ in 0..<5 {
            XCTAssertEqual(tick(host, advancing: 5).progressReportsSent, 0)
        }
        XCTAssertEqual(transport.reports.count, 1, "a run that did not move said nothing")
    }

    // MARK: - A7 — the settled run the phone has to hear about

    func testASettledRunReportsItsTerminalMembersExactlyOnce() throws {
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        tick(host)
        transport.outcomes = [:]

        // The child lands. `decideRunState` on the server turns an all-done
        // member set into `done`, which is what ends the Live Activity through
        // the path DOS-push-transport pinned — so this report IS the ending.
        spawner.emit("18 findings · 14 domains")
        spawner.finishAll(with: ProcessExit(code: 0, signalName: nil))
        let settling = tick(host, advancing: 5)

        XCTAssertEqual(settling.progressReportsSent, 1)
        let final = try XCTUnwrap(transport.reports.last)
        XCTAssertEqual(final.members.map(\.state), [.done])

        // And then silence: the members cannot change again, so nothing is
        // re-sent, and the server refuses a late report on a settled run anyway.
        for _ in 0..<3 {
            XCTAssertEqual(tick(host, advancing: 5).progressReportsSent, 0)
        }
    }

    func testARetryingMemberIsReportedAsRetryingWithItsAttemptCount() throws {
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        tick(host)

        spawner.finishAll(with: ProcessExit(code: nil, signalName: "SIGKILL"))
        let after = tick(host, advancing: 1)

        XCTAssertEqual(after.progressReportsSent, 1)
        let sent = try XCTUnwrap(transport.reports.last)
        XCTAssertEqual(sent.members.first?.state, .retrying)
        // `attempt 2 of 30` is what the phone renders, and it comes from here —
        // the first try is attempt 1, so one death makes the next one 2.
        XCTAssertEqual(sent.members.first?.attempt, 2)
        // Deliberately nil: the engine's `.memberRetrying` sets no failure class,
        // because the mock is explicit that a retrying member is a warning and
        // not a failure. Reporting one would put a red state on a phone for a
        // provider that was merely busy.
        XCTAssertNil(sent.members.first?.failure)
    }

    // MARK: - A5 — dormant, and honestly so

    func testWithNoCredentialNothingLeavesThisMacAndNothingIsAnError() throws {
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter(credential: nil))

        try writeStartIntent()
        let report = tick(host)

        XCTAssertEqual(report.progressReportsSent, 0)
        XCTAssertEqual(report.progressReportErrors, [], "not being paired is not a failure")
        XCTAssertEqual(report.progressReportsSuppressed, ["This Mac is not paired with a fleet."])
        XCTAssertTrue(transport.reports.isEmpty)
    }

    func testWithNoUsableEndpointNothingIsBuiltAgainstIt() throws {
        let dispatcher = makeDispatcher()
        let reporter = RunProgressReporter(
            endpoint: { ProgressEndpoint.resolve("not a url") },
            credential: DeviceCredential.stub("device-credential"),
            transport: transport
        )
        let host = makeHost(dispatcher, progress: reporter)

        try writeStartIntent()
        let report = tick(host)

        XCTAssertEqual(report.progressReportsSent, 0)
        XCTAssertEqual(report.progressReportsSuppressed, ["No usable endpoint is configured."])
        XCTAssertTrue(transport.reports.isEmpty)
    }

    func testTheDefaultHostReportsNothingAndBreaksNothing() throws {
        // `RunHost(dispatcher:)` — the construction site `ShellStore` uses,
        // untouched by this feature. It gets the real reporter, which is dormant
        // because this Mac has no credential, so the shell keeps working and no
        // request is made.
        let dispatcher = makeDispatcher()
        let host = RunHost(
            dispatcher: dispatcher,
            inbox: IntentInbox(paths: paths),
            availability: RunnerAvailabilityCache(probe: { [self] in [readyClaude()] }),
            clock: { self.now }
        )

        try writeStartIntent()
        let report = tick(host)

        XCTAssertEqual(report.consumed, 1, "the tick still did its work")
        XCTAssertEqual(report.progressReportsSent, 0)
        XCTAssertEqual(report.progressReportErrors, [])
        XCTAssertFalse(report.progressReportsSuppressed.isEmpty, "and said why it sent nothing")
    }

    // MARK: - A6 — the 404 that must not repeat

    func testARunTheCloudDoesNotHaveIsDisownedAfterOneRefusal() throws {
        transport.defaultOutcome = .notFound
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        XCTAssertEqual(tick(host).progressReportsSent, 1)

        // Every Mac-local run is a run the cloud has never heard of until
        // cloud→Mac dispatch lands. Retrying that every five seconds for an hour
        // is a client attacking its own server.
        spawner.finishAll(with: ProcessExit(code: 0, signalName: nil))
        for _ in 0..<4 {
            XCTAssertEqual(tick(host, advancing: 5).progressReportsSent, 0)
        }
        XCTAssertEqual(transport.reports.count, 1)
    }

    func testARejectedCredentialSilencesTheReporterRatherThanRetrying() throws {
        transport.defaultOutcome = .unauthorised
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        let first = tick(host)
        XCTAssertEqual(first.progressReportsSent, 1)
        XCTAssertEqual(first.progressReportErrors, ["The fleet rejected this Mac's credential."])

        spawner.finishAll(with: ProcessExit(code: 0, signalName: nil))
        let second = tick(host, advancing: 5)
        XCTAssertEqual(second.progressReportsSent, 0)
        XCTAssertEqual(
            second.progressReportsSuppressed, ["The fleet rejected this Mac's credential."]
        )
        XCTAssertEqual(transport.reports.count, 1)
    }

    // MARK: - DOS-run-attention A4: the error reaches a person

    /// End to end, through the real host, to the file the shell reads.
    ///
    /// `progressReportErrors` was computed on every tick and read by nothing
    /// outside this suite — the same condition `refusals` and
    /// `progressReportsSuppressed` were in before `HostNotices`. Asserting it on
    /// the `TickReport` alone would have re-created that: a value that is correct
    /// and reaches nobody.
    func testARejectedReportReachesTheStatusFileAsItsOwnKind() throws {
        transport.defaultOutcome = .unauthorised
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        _ = tick(host)

        let snapshot = try JSONDecoder().decode(
            StatusSnapshot.self, from: Data(contentsOf: paths.statusFile)
        )
        let delivery = snapshot.attention.filter { $0.kind == .delivery }
        XCTAssertEqual(delivery.map(\.message), ["The fleet rejected this Mac's credential."])
        XCTAssertTrue(snapshot.needsAttention, "and the menu bar says there is something to read")
    }

    /// A rejected report is not a run stopping. The run carries on, and nothing
    /// about this row may reach the dark terminal block — which DESIGN.md
    /// reserves for a run that is actually executing.
    func testARejectedReportDoesNotDisturbTheRunItWasReporting() throws {
        transport.defaultOutcome = .unauthorised
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        _ = tick(host)

        let snapshot = try JSONDecoder().decode(
            StatusSnapshot.self, from: Data(contentsOf: paths.statusFile)
        )
        let run = try XCTUnwrap(snapshot.runs.first)
        XCTAssertEqual(run.state, .running, "the delivery failed, not the run")
        XCTAssertNil(run.reason)
        XCTAssertTrue(
            snapshot.attention.allSatisfy { $0.kind != .failure },
            "a report that did not arrive is not a run that stopped"
        )
    }

    // MARK: - DOS-macos-credential — one verdict, and it destroys nothing

    /// The 401 handler is still this reporter's. What changed is where the
    /// verdict is kept, so agent mode and the vault row read the same one instead
    /// of each forming their own.
    func testTheRejectionIsVisibleToEverySeamAndKeepsTheCredential() throws {
        transport.defaultOutcome = .unauthorised
        let credential = DeviceCredential.stub("device-credential")
        let dispatcher = makeDispatcher()
        let host = makeHost(
            dispatcher,
            progress: RunProgressReporter(
                endpoint: { self.endpoint }, credential: credential, transport: transport
            )
        )

        XCTAssertFalse(credential.isRejected)
        try writeStartIntent()
        _ = tick(host)

        XCTAssertTrue(credential.isRejected, "the other two seams read this, not a private Bool")
        XCTAssertNil(credential.current)
        // And the bytes are still there: a bad minute upstream must not force a
        // re-pair that needs somebody present to read a code aloud.
        XCTAssertEqual(credential.state, .rejected)
        credential.clear()
        XCTAssertEqual(credential.state, .absent)
    }

    /// A Mac paired after launch does not have to be relaunched — the credential
    /// is read at send time, not captured at construction.
    func testACredentialThatArrivesAfterLaunchIsPickedUpOnTheNextTick() throws {
        let credential = DeviceCredential.stub(nil)
        let dispatcher = makeDispatcher()
        let host = makeHost(
            dispatcher,
            progress: RunProgressReporter(
                endpoint: { self.endpoint }, credential: credential, transport: transport
            )
        )

        try writeStartIntent()
        let dormant = tick(host)
        XCTAssertEqual(dormant.progressReportsSent, 0)
        XCTAssertEqual(dormant.progressReportsSuppressed, ["This Mac is not paired with a fleet."])

        try credential.adopt("dev_arrived-later")

        // The run is deliberately still live. A run that settled while this Mac
        // was unpaired is adopted silently by the ledger — rule 2, and the right
        // answer: nobody wants a burst of history posted the moment a Mac pairs.
        let live = tick(host, advancing: 5)
        XCTAssertEqual(live.progressReportsSent, 1)
        XCTAssertEqual(transport.credentials, ["dev_arrived-later"])
    }


    func testATransportThatHangsDoesNotHangTheTick() throws {
        transport.stalls = true
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        let report = tick(host)

        XCTAssertEqual(report.consumed, 1)
        XCTAssertEqual(report.progressReportsSent, 1)
        XCTAssertNil(report.publishError, "the tick got past reporting to publishing")

        // And the run keeps advancing while that request never answers.
        spawner.finishAll(with: ProcessExit(code: 0, signalName: nil))
        tick(host, advancing: 5)
        let record = try XCTUnwrap(dispatcher.withEngine { $0.allRecords.first })
        XCTAssertEqual(record.members.first?.state, .done)
    }

    func testAServerErrorIsCountedAndChangesNothingAboutTheRun() throws {
        transport.defaultOutcome = .failed("HTTP 500")
        let dispatcher = makeDispatcher()
        let host = makeHost(dispatcher, progress: makeReporter())

        try writeStartIntent()
        let first = tick(host)
        XCTAssertEqual(first.progressReportErrors.count, 1)

        spawner.finishAll(with: ProcessExit(code: 0, signalName: nil))
        let second = tick(host, advancing: 5)

        // Still reporting — a 500 is a bad minute, not a verdict about this run.
        XCTAssertEqual(second.progressReportsSent, 1)
        let record = try XCTUnwrap(dispatcher.withEngine { $0.allRecords.first })
        XCTAssertEqual(record.members.first?.state, .done)
        XCTAssertNil(second.publishError)
    }

    // MARK: - A3 — the ceiling, reached through the host

    func testReportsStopAtTheCeilingAndTheHostSaysSo() throws {
        let dispatcher = makeDispatcher()
        let reporter = RunProgressReporter(
            endpoint: { self.endpoint },
            credential: DeviceCredential.stub("device-credential"),
            transport: transport,
            limiter: ProgressRateLimiter(ceiling: 1, window: 60)
        )
        let host = makeHost(dispatcher, progress: reporter)

        try writeStartIntent()
        XCTAssertEqual(tick(host).progressReportsSent, 1)

        spawner.finishAll(with: ProcessExit(code: 0, signalName: nil))
        let refused = tick(host, advancing: 5)

        XCTAssertEqual(refused.progressReportsSent, 0)
        XCTAssertEqual(refused.progressReportsSuppressed.count, 1)
        XCTAssertTrue(
            refused.progressReportsSuppressed[0].contains("ceiling"),
            "quiet because the ceiling is full is a different fact from quiet because nothing moved"
        )
        XCTAssertEqual(transport.reports.count, 1)
    }

    func testWhatTheCeilingHeldBackIsSentOnceThereIsRoom() throws {
        let dispatcher = makeDispatcher()
        let reporter = RunProgressReporter(
            endpoint: { self.endpoint },
            credential: DeviceCredential.stub("device-credential"),
            transport: transport,
            limiter: ProgressRateLimiter(ceiling: 1, window: 60)
        )
        let host = makeHost(dispatcher, progress: reporter)

        try writeStartIntent()
        tick(host)
        spawner.finishAll(with: ProcessExit(code: 0, signalName: nil))
        XCTAssertEqual(tick(host, advancing: 5).progressReportsSent, 0)

        // The window clears. The run has not changed since it was held back, and
        // it is reported anyway — because the ledger recorded what was SENT, and
        // a report that never went out is news the phone has still not heard.
        let later = tick(host, advancing: 60)
        XCTAssertEqual(later.progressReportsSent, 1)
        XCTAssertEqual(transport.reports.last?.members.map(\.state), [.done])
    }

    // MARK: - The outcome comes back on somebody else's thread

    /// Answers on a background queue, which is what `URLSession` actually does.
    private final class OffQueueTransport: ProgressTransport, @unchecked Sendable {
        let outcome: ProgressOutcome
        let answered = XCTestExpectation(description: "the transport answered")
        private let lock = NSLock()
        private var _count = 0
        var count: Int { lock.withLock { _count } }

        init(outcome: ProgressOutcome) { self.outcome = outcome }

        func send(
            _ report: RunProgressReport,
            to endpoint: URL,
            credential: String,
            completion: @escaping @Sendable (ProgressOutcome) -> Void
        ) {
            lock.withLock { _count += 1 }
            let outcome = self.outcome
            let answered = self.answered
            DispatchQueue.global().async {
                completion(outcome)
                answered.fulfill()
            }
        }
    }

    func testAnOutcomeArrivingOnAnotherQueueStillDisownsTheRun() throws {
        // The ledger is read on the tick's thread and written on the transport's,
        // so this is the arrangement its lock exists for. Asserted through
        // behaviour rather than by inspection: the 404 lands late, and the next
        // tick must still be silent.
        let transport = OffQueueTransport(outcome: .notFound)
        let dispatcher = makeDispatcher()
        let reporter = RunProgressReporter(
            endpoint: { self.endpoint },
            credential: DeviceCredential.stub("device-credential"),
            transport: transport
        )
        let host = makeHost(dispatcher, progress: reporter)

        try writeStartIntent()
        XCTAssertEqual(tick(host).progressReportsSent, 1)
        wait(for: [transport.answered], timeout: 5)

        spawner.finishAll(with: ProcessExit(code: 0, signalName: nil))
        XCTAssertEqual(tick(host, advancing: 5).progressReportsSent, 0)
        XCTAssertEqual(transport.count, 1)
    }
}
