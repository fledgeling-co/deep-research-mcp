import XCTest
@testable import DossierKit

/// The Swift run-lifecycle rules must be the TypeScript run-lifecycle rules.
///
/// The Mac is the executor: it spawns the CLI, watches it die, and decides on
/// its own whether to retry — often with no network and never with a server in
/// the loop. Two implementations of "should this retry" that disagree is a way
/// to buy a second report or to abandon one already paid for.
///
/// This suite reads `packages/contract/src/lifecycle.fixtures.json`, the same
/// file `lifecycle.test.ts` reads, so the two sides are pinned to each other
/// rather than each to itself (CP §6.10). Editing either alone fails here.
final class RunLifecycleParityTests: XCTestCase {

    // MARK: - The shared fixture table

    private struct Fixtures: Decodable {
        struct Constants: Decodable {
            let maxTransientAttempts: Int
            let stallWindowMs: Double
            let backoffBaseMs: Double
            let backoffCapMs: Double
            let defaultParkMs: Double
            let maxParkMs: Double
        }
        struct Classification: Decodable {
            let name: String
            let stderr: String?
            let signal: String?
            let httpStatus: Int?
            let expected: String
        }
        struct Backoff: Decodable {
            let attempt: Int
            let ceilingMs: Double
        }
        struct Recovery: Decodable {
            let name: String
            let failure: String
            let phase: String
            let spendCommitted: Bool
            let transientAttemptsUsed: Int
            let retryAfterMs: Double?
            let now: Double
            let jitterFraction: Double
            let expectedAction: String
            let expectedAttempt: Int?
            let expectedDelayMs: Double?
            let expectedResumeAt: Double?
        }
        struct Member: Decodable {
            let id: String
            let label: String
            let state: String
            let failure: String?
        }
        struct RunStateCase: Decodable {
            let name: String
            let members: [Member]
            let cancelledAt: Double?
            let awaitingAnswer: Bool
            let offline: Bool
            let lastProgressAt: Double
            let now: Double
            let expectedState: String
            let expectedUnsettled: [String]
            let expectedFailed: [String]
        }
        struct ProgressCase: Decodable {
            let name: String
            let members: [Member]
            let startedAt: Double
            let now: Double
            let expectedElapsedMs: Double
            let expectedRunning: Int
            let expectedDone: Int
            let expectedRetrying: Int
        }
        struct ElapsedCase: Decodable {
            let millis: Double
            let clock: String
            let words: String
        }
        struct RoutingCase: Decodable {
            struct Device: Decodable {
                let id: String
                let name: String
                let reachable: Bool
            }
            let name: String
            let originDeviceId: String
            let devices: [Device]
            let expectedIds: [String]
            let expectedAlsoSentTo: String?
        }

        let constants: Constants
        let classification: [Classification]
        let backoff: [Backoff]
        let recovery: [Recovery]
        let runState: [RunStateCase]
        let progress: [ProgressCase]
        let elapsed: [ElapsedCase]
        let routing: [RoutingCase]
    }

    /// Located from `#filePath` rather than bundled as an SPM resource: the file
    /// belongs to `packages/contract`, and copying it here would create the
    /// second copy this whole approach exists to prevent.
    private static func loadFixtures() throws -> Fixtures {
        let here = URL(fileURLWithPath: #filePath)
        let repoRoot = here
            .deletingLastPathComponent()  // …/Tests/DossierKitTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/packages/dossier-kit
            .deletingLastPathComponent()  // …/packages
            .deletingLastPathComponent()  // repo root
        let fixtures = repoRoot
            .appendingPathComponent("packages/contract/src/lifecycle.fixtures.json")
        let data = try Data(contentsOf: fixtures)
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    private static func date(_ millis: Double) -> Date {
        Date(timeIntervalSince1970: millis / 1000)
    }

    private static func member(_ raw: Fixtures.Member) -> RunMemberView {
        RunMemberView(
            id: raw.id,
            label: raw.label,
            state: MemberState(rawValue: raw.state) ?? .pending,
            failure: raw.failure.flatMap(FailureClass.init(rawValue:))
        )
    }

    func testFixtureFileIsReachable() throws {
        // If this fails the parity suite below is silently testing nothing, so
        // it is asserted separately rather than left to a confusing cascade.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.classification.isEmpty)
        XCTAssertFalse(fixtures.recovery.isEmpty)
        XCTAssertFalse(fixtures.runState.isEmpty)
    }

    // MARK: - Constants

    func testConstantsMatchTheContract() throws {
        let c = try Self.loadFixtures().constants
        XCTAssertEqual(RunLifecycle.maxTransientAttempts, c.maxTransientAttempts)
        XCTAssertEqual(RunLifecycle.stallWindow, c.stallWindowMs / 1000)
        XCTAssertEqual(RunLifecycle.backoffBase, c.backoffBaseMs / 1000)
        XCTAssertEqual(RunLifecycle.backoffCap, c.backoffCapMs / 1000)
        XCTAssertEqual(RunLifecycle.defaultPark, c.defaultParkMs / 1000)
        XCTAssertEqual(RunLifecycle.maxPark, c.maxParkMs / 1000)
    }

    // MARK: - Classification

    func testClassificationMatchesTheContract() throws {
        for row in try Self.loadFixtures().classification {
            let actual = FailureClassifier.classify(
                FailureEvidence(signal: row.signal, stderr: row.stderr, httpStatus: row.httpStatus)
            )
            XCTAssertEqual(actual.rawValue, row.expected, row.name)
        }
    }

    func testUnknownFailuresAreTransient() {
        // The whole argument of the module. lifeline: of 1,816 dead agents every
        // cause but one was temporary, so "unknown" resolving to "fatal" is
        // wrong 1,815 times out of 1,816.
        for stderr in ["", "zxcvbnm", "panic: runtime error", "Error 0x8007000E", "???"] {
            XCTAssertEqual(
                FailureClassifier.classify(FailureEvidence(stderr: stderr)), .transient, stderr
            )
        }
    }

    func testPermanentIsNeverReturnedWithoutPositiveEvidence() {
        // A property, not a case list: nothing lacking a permanent marker may be
        // classified permanent, because that is the classification that kills a run.
        for stderr in ["timed out", "ECONNREFUSED", "exit status 1", "broken pipe"] {
            XCTAssertNotEqual(
                FailureClassifier.classify(FailureEvidence(stderr: stderr)), .permanent, stderr
            )
        }
    }

    // MARK: - Backoff

    func testBackoffCeilingsMatchTheContract() throws {
        for row in try Self.loadFixtures().backoff {
            XCTAssertEqual(
                Backoff.ceiling(attempt: row.attempt), row.ceilingMs / 1000,
                accuracy: 1e-6, "attempt \(row.attempt)"
            )
        }
    }

    func testBackoffNeverExceedsTheCapHoweverCorruptTheCounter() {
        for attempt in [0, -5, 1_000, Int.max / 2] {
            let ceiling = Backoff.ceiling(attempt: attempt)
            XCTAssertTrue(ceiling.isFinite, "attempt \(attempt)")
            XCTAssertLessThanOrEqual(ceiling, RunLifecycle.backoffCap)
            XCTAssertGreaterThanOrEqual(ceiling, 0)
        }
    }

    func testBackoffSurvivesAMisbehavingJitterSource() {
        // A jitter returning NaN must not become a NaN delay: a NaN wait fires
        // immediately and turns a backoff into a hot loop against a provider
        // that has just rate-limited us.
        XCTAssertEqual(Backoff.delay(attempt: 3, jitter: { _ in .nan }), Backoff.ceiling(attempt: 3))
        XCTAssertEqual(Backoff.delay(attempt: 3, jitter: { _ in -100 }), 0)
        XCTAssertEqual(Backoff.delay(attempt: 3, jitter: { $0 * 10 }), Backoff.ceiling(attempt: 3))
    }

    // MARK: - Recovery

    func testRecoveryMatchesTheContract() throws {
        for row in try Self.loadFixtures().recovery {
            let action = RecoveryGuard.decide(
                failure: FailureClass(rawValue: row.failure)!,
                phase: AttemptPhase(rawValue: row.phase)!,
                spendCommitted: row.spendCommitted,
                transientAttemptsUsed: row.transientAttemptsUsed,
                retryAfter: row.retryAfterMs.map { $0 / 1000 },
                now: Self.date(row.now),
                jitter: { $0 * row.jitterFraction }
            )

            switch action {
            case let .retry(_, attempt, delay):
                XCTAssertEqual("retry", row.expectedAction, row.name)
                XCTAssertEqual(attempt, row.expectedAttempt, row.name)
                XCTAssertEqual(delay, (row.expectedDelayMs ?? 0) / 1000, accuracy: 1e-6, row.name)
            case let .park(resumeAt):
                XCTAssertEqual("park", row.expectedAction, row.name)
                XCTAssertEqual(
                    resumeAt.timeIntervalSince1970,
                    (row.expectedResumeAt ?? 0) / 1000,
                    accuracy: 1e-6, row.name
                )
            case .pause:
                XCTAssertEqual("pause", row.expectedAction, row.name)
            case let .fail(_, reason):
                XCTAssertEqual("fail", row.expectedAction, row.name)
                XCTAssertFalse(reason.isEmpty, row.name)
            }
        }
    }

    func testTheMoneyRuleHoldsForEveryCauseClass() {
        // Exhaustive over every class rather than one case, because the branch
        // that would buy a second report must not exist for ANY of them. A class
        // added later without thinking about money fails here.
        for failure in FailureClass.allCases {
            for attempts in [0, 1, 29] {
                let action = RecoveryGuard.decide(
                    failure: failure,
                    phase: .dispatching,
                    spendCommitted: true,
                    transientAttemptsUsed: attempts,
                    now: Date(timeIntervalSince1970: 0),
                    jitter: { $0 }
                )
                XCTAssertFalse(action.isRetry, "\(failure) at attempt \(attempts) re-dispatched a paid job")
            }
        }
    }

    func testRePollingAPaidJobStaysAvailable() {
        // Abandoning a report the user already paid for is the other expensive
        // mistake, and the blunt "never retry a paid run" rule commits it.
        let action = RecoveryGuard.decide(
            failure: .transient,
            phase: .awaiting,
            spendCommitted: true,
            transientAttemptsUsed: 4,
            now: Date(timeIntervalSince1970: 0),
            jitter: { $0 }
        )
        XCTAssertTrue(action.isRetry)
    }

    func testOfflineAndCapacityNeverConsumeTheAttemptBudget() {
        // A run that would have finished must not die at attempt 30 because a
        // provider was busy — the exact shape lifeline measured.
        for failure in [FailureClass.offline, .capacity] {
            let action = RecoveryGuard.decide(
                failure: failure,
                phase: .dispatching,
                spendCommitted: false,
                transientAttemptsUsed: RunLifecycle.maxTransientAttempts + 100,
                now: Date(timeIntervalSince1970: 0),
                jitter: { $0 }
            )
            if case .fail = action { XCTFail("\(failure) exhausted the attempt budget") }
        }
    }

    func testAParkAlwaysNamesAFutureResumeInsideTheCeiling() {
        let now = Date(timeIntervalSince1970: 5)
        for retryAfter in [nil, 0, -1, 1, 45, 10 * RunLifecycle.maxPark] as [TimeInterval?] {
            let action = RecoveryGuard.decide(
                failure: .capacity, phase: .dispatching, spendCommitted: false,
                transientAttemptsUsed: 0, retryAfter: retryAfter, now: now, jitter: { $0 }
            )
            guard case let .park(resumeAt) = action else {
                XCTFail("expected a park for retryAfter \(String(describing: retryAfter))")
                continue
            }
            XCTAssertGreaterThan(resumeAt, now)
            XCTAssertLessThanOrEqual(resumeAt, now.addingTimeInterval(RunLifecycle.maxPark))
        }
    }

    // MARK: - Settling

    func testRunStatesMatchTheContract() throws {
        for row in try Self.loadFixtures().runState {
            let decision = RunSettler.decide(
                members: row.members.map(Self.member),
                cancelledAt: row.cancelledAt.map(Self.date),
                awaitingAnswer: row.awaitingAnswer,
                offline: row.offline,
                lastProgressAt: Self.date(row.lastProgressAt),
                now: Self.date(row.now)
            )
            XCTAssertEqual(decision.state.rawValue, row.expectedState, row.name)
            XCTAssertEqual(decision.unsettled, row.expectedUnsettled, row.name)
            XCTAssertEqual(decision.failed, row.expectedFailed, row.name)
        }
    }

    func testTheInvariantNeverReturnsDoneWithAnUnsettledMember() {
        // Exhaustive over every member-state combination up to three members and
        // over both circumstance flags. This is the type-level form of the
        // defect the brief names — "a run reporting completed having lost work"
        // — so it is proved by enumeration rather than by a few examples.
        let states = MemberState.allCases
        var checked = 0

        for a in states {
            for b in states {
                for c in states {
                    for offline in [false, true] {
                        for awaiting in [false, true] {
                            let members = [
                                RunMemberView(id: "a", label: "a", state: a),
                                RunMemberView(id: "b", label: "b", state: b),
                                RunMemberView(id: "c", label: "c", state: c),
                            ]
                            let decision = RunSettler.decide(
                                members: members,
                                cancelledAt: nil,
                                awaitingAnswer: awaiting,
                                offline: offline,
                                lastProgressAt: Date(timeIntervalSince1970: 0),
                                now: Date(timeIntervalSince1970: RunLifecycle.stallWindow * 4)
                            )
                            checked += 1
                            if decision.state == .done {
                                XCTAssertTrue(
                                    decision.unsettled.isEmpty,
                                    "done with unsettled \(decision.unsettled) for \(a)/\(b)/\(c)"
                                )
                            }
                            // The converse: an unsettled member is never dropped
                            // from the report, whatever state the run settled into.
                            let expected = members.filter { !$0.state.isTerminal }.map(\.id)
                            XCTAssertEqual(decision.unsettled, expected, "\(a)/\(b)/\(c)")
                        }
                    }
                }
            }
        }

        XCTAssertEqual(checked, states.count * states.count * states.count * 4)
    }

    func testALostMemberSettlesStalledRatherThanDone() {
        let decision = RunSettler.decide(
            members: [
                RunMemberView(id: "lost", label: "gemini", state: .running),
                RunMemberView(id: "ok", label: "codex-cli", state: .done),
            ],
            cancelledAt: nil,
            awaitingAnswer: false,
            offline: false,
            lastProgressAt: Date(timeIntervalSince1970: 0),
            now: Date(timeIntervalSince1970: RunLifecycle.stallWindow + 1)
        )
        XCTAssertEqual(decision.state, .stalled)
        XCTAssertEqual(decision.unsettled, ["lost"])
        XCTAssertTrue(decision.reason?.contains("never reported") ?? false)
    }

    func testEveryRunStateIsReachable() {
        // No decorative state: if one cannot be produced it is either dead or
        // the settler cannot express something the mocks draw.
        let epoch = Date(timeIntervalSince1970: 0)
        let soon = Date(timeIntervalSince1970: 1)
        let late = Date(timeIntervalSince1970: RunLifecycle.stallWindow + 2)

        func decide(
            _ state: MemberState, cancelled: Date? = nil, awaiting: Bool = false,
            offline: Bool = false, now: Date = soon
        ) -> RunState {
            RunSettler.decide(
                members: [RunMemberView(id: "m", label: "m", state: state)],
                cancelledAt: cancelled, awaitingAnswer: awaiting, offline: offline,
                lastProgressAt: epoch, now: now
            ).state
        }

        var reached: Set<RunState> = []
        reached.insert(decide(.done))
        reached.insert(decide(.failed))
        reached.insert(decide(.running))
        reached.insert(decide(.retrying))
        reached.insert(decide(.running, now: late))
        reached.insert(decide(.running, offline: true))
        reached.insert(decide(.pending, awaiting: true))
        reached.insert(decide(.running, cancelled: soon))

        XCTAssertEqual(reached, Set(RunState.allCases))
    }

    // MARK: - Progress

    func testProgressMatchesTheContract() throws {
        for row in try Self.loadFixtures().progress {
            let progress = RunProgress.of(
                members: row.members.map(Self.member),
                startedAt: Self.date(row.startedAt),
                now: Self.date(row.now)
            )
            XCTAssertEqual(progress.elapsed, row.expectedElapsedMs / 1000, accuracy: 1e-6, row.name)
            XCTAssertEqual(progress.running, row.expectedRunning, row.name)
            XCTAssertEqual(progress.done, row.expectedDone, row.name)
            XCTAssertEqual(progress.retrying, row.expectedRetrying, row.name)
        }
    }

    func testProgressNeverGoesNegativeOnAClockSkew() {
        let progress = RunProgress.of(
            members: [],
            startedAt: Date(timeIntervalSince1970: 10),
            now: Date(timeIntervalSince1970: 0)
        )
        XCTAssertEqual(progress.elapsed, 0)
    }

    func testElapsedFormatsMatchTheContract() throws {
        for row in try Self.loadFixtures().elapsed {
            XCTAssertEqual(Elapsed.format(row.millis / 1000, .clock), row.clock, "\(row.millis)")
            XCTAssertEqual(Elapsed.format(row.millis / 1000, .words), row.words, "\(row.millis)")
        }
    }

    func testElapsedFloorsAtZero() {
        XCTAssertEqual(Elapsed.format(-5, .clock), "0:00")
    }

    // MARK: - Question routing

    func testRoutingMatchesTheContract() throws {
        for row in try Self.loadFixtures().routing {
            let deliveries = QuestionRouter.route(
                originDeviceId: row.originDeviceId,
                devices: row.devices.map {
                    QuestionRouter.Target(id: $0.id, name: $0.name, reachable: $0.reachable)
                }
            )
            XCTAssertEqual(deliveries.map(\.deviceId), row.expectedIds, row.name)
            XCTAssertEqual(QuestionRouter.alsoSentTo(deliveries), row.expectedAlsoSentTo, row.name)
        }
    }

    func testExactlyOneOriginIsMarked() {
        let deliveries = QuestionRouter.route(
            originDeviceId: "d1",
            devices: [
                .init(id: "d1", name: "Studio Mac", reachable: true),
                .init(id: "d2", name: "iPhone", reachable: true),
            ]
        )
        XCTAssertEqual(deliveries.filter(\.isOrigin).count, 1)
        XCTAssertTrue(deliveries.first?.isOrigin ?? false)
    }

    func testQuestionPositionMatchesBothMocks() {
        let question = ClarifyingQuestion(
            id: "q", runId: "r", ordinal: 2, total: 4,
            prompt: "What decision does this inform, and for whom?",
            askedAt: Date(timeIntervalSince1970: 0)
        )
        XCTAssertEqual(question.position, "Question 2 of 4")
    }

    // MARK: - Notices

    func testNoticeCopyMatchesTheIOSMock() {
        let question = RunNotices.notice(
            kind: .question, runTitle: "x",
            questionPrompt: "What decision does this inform, and for whom?"
        )
        XCTAssertEqual(question.title, "One question before I spend")
        XCTAssertEqual(
            question.body,
            "What decision does this inform, and for whom? Tap to answer — the run is waiting."
        )

        let landed = RunNotices.notice(
            kind: .landed, runTitle: "Vector DB memory claims",
            summary: "Five vendors publish figures."
        )
        XCTAssertEqual(landed.title, "Report ready — Vector DB memory claims")
        XCTAssertEqual(landed.body, "Five vendors publish figures.")
    }

    func testNoNoticeIsEverBlank() {
        for kind in RunNoticeKind.allCases {
            let notice = RunNotices.notice(kind: kind, runTitle: "A run")
            XCTAssertFalse(notice.title.isEmpty, kind.rawValue)
            XCTAssertFalse(notice.body.isEmpty, kind.rawValue)
        }
    }

    // MARK: - State predicates

    func testLivenessAgreesWithTheLedger() {
        XCTAssertEqual(
            Set(RunState.allCases.filter(\.isLive)), [.running, .retrying, .paused]
        )
        // Blocked on a person is not live: nothing progresses until someone types.
        XCTAssertFalse(RunState.awaitingAnswer.isLive)
    }

    func testOnlyDoneAndFailedAreTerminalForAMember() {
        XCTAssertEqual(Set(MemberState.allCases.filter(\.isTerminal)), [.done, .failed])
    }
}
