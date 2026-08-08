import XCTest
@testable import DossierRunners

final class RunnerGuardTests: XCTestCase {
    private let job = RunnerJob(question: "q")

    private func status(
        _ descriptor: RunnerDescriptor,
        _ state: RunnerState,
        path: String? = "/opt/homebrew/bin/x"
    ) -> RunnerStatus {
        RunnerStatus(
            descriptor: descriptor,
            state: state,
            resolvedPath: state == .ready ? path.map { URL(fileURLWithPath: $0) } : nil,
            version: "test",
            identifiedBy: state == .ready ? .versionString : nil
        )
    }

    func testAStillAvailableRunnerIsAcceptedAndCarriesItsExecution() {
        let ready = [status(RunnerCatalogue.claudeOpus, .ready)]
        let decision = RunnerGuard.decide(
            chosen: .claudeOpus, selectedWhen: ready, reprobe: { ready }, job: job
        )
        guard case let .accepted(runner, execution) = decision else {
            return XCTFail("expected acceptance, got \(decision)")
        }
        XCTAssertEqual(runner, .claudeOpus)
        guard case let .subprocess(invocation) = execution else {
            return XCTFail("Claude should produce a subprocess invocation")
        }
        XCTAssertEqual(invocation.arguments.last, job.prompt)
    }

    // MARK: - the acceptance criterion

    /// "Choosing a runner that becomes unavailable mid-selection fails before
    /// spend." Signed in when the picker was drawn; signed out by the time the job
    /// starts.
    func testARunnerThatSignsOutBetweenSelectionAndStartIsRefusedBeforeSpend() {
        let atSelection = [
            status(RunnerCatalogue.claudeOpus, .ready),
            status(RunnerCatalogue.cursor, .ready),
        ]
        let now = [
            status(RunnerCatalogue.claudeOpus, .presentUnauthed),
            status(RunnerCatalogue.cursor, .ready),
        ]

        let decision = RunnerGuard.decide(
            chosen: .claudeOpus, selectedWhen: atSelection, reprobe: { now }, job: job
        )
        guard case let .refused(refusal) = decision else {
            return XCTFail("expected a refusal, got \(decision)")
        }
        XCTAssertFalse(refusal.charged)
        XCTAssertEqual(refusal.stateAtSelection, .ready)
        XCTAssertEqual(refusal.stateNow, .presentUnauthed)
        XCTAssertTrue(refusal.message.contains("stopped being usable between choosing it and starting"))
        XCTAssertTrue(refusal.message.contains("nothing has been charged"))
    }

    /// A CLI upgraded into a build that no longer identifies itself is refused for
    /// that reason specifically, not collapsed into "unavailable".
    func testARunnerThatBecomesUnidentifiableIsRefusedWithThatReason() {
        let atSelection = [status(RunnerCatalogue.cursor, .ready)]
        let now = [
            RunnerStatus(
                descriptor: RunnerCatalogue.cursor,
                state: .ambiguous(.versionDoesNotIdentify(reported: "2026.07.17-3e2a980")),
                resolvedPath: URL(fileURLWithPath: "/usr/local/bin/cursor-agent")
            )
        ]
        let decision = RunnerGuard.decide(
            chosen: .cursor, selectedWhen: atSelection, reprobe: { now }, job: job
        )
        guard case let .refused(refusal) = decision else {
            return XCTFail("expected a refusal, got \(decision)")
        }
        XCTAssertTrue(refusal.message.contains("does not identify it"))
        XCTAssertFalse(refusal.charged)
    }

    func testARunnerThatDisappearsEntirelyIsRefused() {
        let atSelection = [status(RunnerCatalogue.codex, .ready)]
        let decision = RunnerGuard.decide(
            chosen: .codex, selectedWhen: atSelection, reprobe: { [] }, job: job
        )
        guard case let .refused(refusal) = decision else {
            return XCTFail("expected a refusal, got \(decision)")
        }
        XCTAssertEqual(refusal.stateNow, .absent)
        XCTAssertFalse(refusal.charged)
    }

    // MARK: - the alternatives are rows, not a sentence

    func testARefusalOffersUsableAlternativesFirstAndHidesNone() {
        let atSelection = [status(RunnerCatalogue.claudeOpus, .ready)]
        let now = [
            status(RunnerCatalogue.claudeOpus, .presentUnauthed),
            status(RunnerCatalogue.codex, .absent),
            status(RunnerCatalogue.cursor, .ready),
            status(RunnerCatalogue.vercelAISDK, .ready),
        ]
        let decision = RunnerGuard.decide(
            chosen: .claudeOpus, selectedWhen: atSelection, reprobe: { now }, job: job
        )
        guard case let .refused(refusal) = decision else {
            return XCTFail("expected a refusal, got \(decision)")
        }

        XCTAssertEqual(refusal.alternatives.map(\.id), [.cursor, .vercelAISDK, .codex])
        XCTAssertEqual(refusal.alternatives.map(\.available), [true, true, false])
        // Every row carries a reason, including the one that cannot be used.
        XCTAssertTrue(refusal.alternatives.allSatisfy { !$0.detail.isEmpty })
        // The refused runner is not offered as its own alternative.
        XCTAssertFalse(refusal.alternatives.contains { $0.id == .claudeOpus })
    }

    func testNothingIsChargedOnAnyRefusalPath() {
        let paths: [[RunnerStatus]] = [
            [],
            [status(RunnerCatalogue.claudeOpus, .absent)],
            [status(RunnerCatalogue.claudeOpus, .presentUnauthed)],
            [status(RunnerCatalogue.claudeOpus, .ambiguous(.versionProbeTimedOut(milliseconds: 4_000)))],
        ]
        for now in paths {
            let decision = RunnerGuard.decide(
                chosen: .claudeOpus,
                selectedWhen: [status(RunnerCatalogue.claudeOpus, .ready)],
                reprobe: { now },
                job: job
            )
            guard case let .refused(refusal) = decision else {
                return XCTFail("expected a refusal for \(now.first?.state as Any)")
            }
            XCTAssertFalse(refusal.charged)
        }
    }

    /// The guard re-probes rather than trusting what the picker showed — the whole
    /// point of CP §6.14. A stale snapshot claiming "ready" cannot get past it.
    func testTheStaleSnapshotIsNeverTrusted() {
        let stale = [status(RunnerCatalogue.claudeOpus, .ready)]
        var probes = 0
        let decision = RunnerGuard.decide(
            chosen: .claudeOpus,
            selectedWhen: stale,
            reprobe: {
                probes += 1
                return [self.status(RunnerCatalogue.claudeOpus, .absent)]
            },
            job: job
        )
        XCTAssertEqual(probes, 1)
        XCTAssertFalse(decision.isAccepted)
    }
}
