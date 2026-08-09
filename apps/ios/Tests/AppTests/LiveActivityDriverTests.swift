import XCTest
import DossierKit
@testable import Dossier

/// The loop `DOS-push-transport` §9.1 said was missing, and the guard that had
/// to come with it.
///
/// ActivityKit has no simulator seam — `Activity.request` cannot be made to
/// succeed here — so these assert the *decision* the driver reaches, which is
/// the part that was wrong. Compilation is not a delivery, and this suite does
/// not claim otherwise.
@MainActor
final class LiveActivityDriverTests: XCTestCase {

    /// A reader that answers exactly what it is told to.
    private struct StubReader: SnapshotReading {
        let snapshot: WidgetSnapshot
        let outcome: WidgetSnapshotReader.Outcome

        func load() -> (snapshot: WidgetSnapshot, outcome: WidgetSnapshotReader.Outcome) {
            (snapshot, outcome)
        }
    }

    private let now = Date(timeIntervalSince1970: 1_700_000_000)

    private func snapshotWithLiveRun() -> WidgetSnapshot {
        WidgetSnapshot(
            updatedAtMillis: Int(now.timeIntervalSince1970 * 1000),
            machineName: "Studio Mac",
            runs: [
                WidgetSnapshot.Run(
                    id: "run-1",
                    title: "Vector DB memory claims",
                    runner: "claude-cli",
                    startedAtMillis: Int(now.timeIntervalSince1970 * 1000) - 60_000,
                    state: .running,
                    running: 1
                )
            ]
        )
    }

    // MARK: - A9 — an absent source is not evidence about a run

    func testAnAbsentSnapshotSourceDecidesNothing() {
        // This is the state this phone is actually in: `group.app.dossier` is
        // unprovisioned, no file exists at the path, and the reader says
        // `.absent` on every call. Without this guard the ticker would be
        // destructive rather than inert — `ActivityLifecycle.directive` ends an
        // active Activity whose run is missing from the snapshot, and an empty
        // snapshot is missing every run.
        let driver = LiveActivityDriver(
            reader: StubReader(snapshot: .never, outcome: .absent)
        )
        XCTAssertNil(driver.decide(now: now))
    }

    func testAnUnreadableSnapshotSourceDecidesNothing() {
        let driver = LiveActivityDriver(
            reader: StubReader(snapshot: .never, outcome: .unreadable("not a status document"))
        )
        XCTAssertNil(driver.decide(now: now))
    }

    func testTheOrphanRuleIsWhatTheGuardIsProtectingAgainst() {
        // Stated as a fact rather than as an argument in a comment: fed the
        // empty snapshot an unprovisioned group produces, the lifecycle really
        // does say "end this Activity as stalled". The guard is what stops that
        // verdict being reached from no evidence at all.
        let directive = ActivityLifecycle.directive(
            for: .never, activeActivityRunId: "run-1", now: now
        )
        XCTAssertEqual(
            directive, .end(runId: "run-1", settlement: .stalled, dismissal: .after(15 * 60))
        )
    }

    // MARK: - A readable source decides normally

    func testAReadableSnapshotWithALiveRunStartsAnActivity() {
        let driver = LiveActivityDriver(
            reader: StubReader(snapshot: snapshotWithLiveRun(), outcome: .read)
        )
        let decided = driver.decide(now: now)
        XCTAssertEqual(decided?.directive, .start(runId: "run-1"))
    }

    func testAReadableSnapshotWithNoRunsDecidesNothingToDo() {
        // `.none`, not nil: the source spoke and said there is nothing running,
        // which is a different fact from the source not being there.
        let empty = WidgetSnapshot(
            updatedAtMillis: Int(now.timeIntervalSince1970 * 1000), machineName: "Studio Mac"
        )
        let driver = LiveActivityDriver(reader: StubReader(snapshot: empty, outcome: .read))
        XCTAssertEqual(driver.decide(now: now)?.directive, ActivityLifecycle.ActivityDirective.none)
    }

    // MARK: - The four endings, from this side of the wire

    func testTheFourEndingsAreTheStringsTheServerSends() {
        // `apps/api` sends `TERMINAL_ACTIVITY_NOTES` and this phone READS them —
        // `DossierActivityState.dot` branches on "Report ready" to pick the ok
        // dot over the warn one. The cross-language pin lives in
        // `LiveActivityWireTests`; this asserts the same four from the app
        // target, so a rewording here fails here too.
        XCTAssertEqual(ActivityLifecycle.Settlement.done.headline, "Report ready")
        XCTAssertEqual(ActivityLifecycle.Settlement.failed.headline, "Run failed")
        XCTAssertEqual(ActivityLifecycle.Settlement.cancelled.headline, "Stopped")
        XCTAssertEqual(ActivityLifecycle.Settlement.stalled.headline, "Stopped")
    }
}

/// The ticker's own decisions: when it runs, and when it must not.
@MainActor
final class LiveActivityTickerTests: XCTestCase {

    private final class FakeScheduler: ActivityTickScheduling {
        private(set) var startedIntervals: [TimeInterval] = []
        private(set) var stopCount = 0
        private var body: (@MainActor () -> Void)?

        func start(every interval: TimeInterval, _ body: @escaping @MainActor () -> Void) {
            startedIntervals.append(interval)
            self.body = body
        }

        func stop() {
            stopCount += 1
            body = nil
        }

        var isScheduled: Bool { body != nil }
    }

    func testTheCadenceIsTheStaleWindowRatherThanTheHostsFiveSeconds() {
        // The phone is not the writer. This loop exists for the watchdogs, which
        // measure a deadline rather than a change.
        XCTAssertEqual(LiveActivityTicker.interval, ActivityLifecycle.staleWindow)
        XCTAssertEqual(LiveActivityTicker.interval, 30)
    }

    func testItRunsWhileTheSceneIsActiveAndStopsOtherwise() {
        let scheduler = FakeScheduler()
        let ticker = LiveActivityTicker(scheduler: scheduler)

        ticker.scenePhaseChanged(to: .active)
        XCTAssertTrue(ticker.isRunning)
        XCTAssertEqual(scheduler.startedIntervals, [LiveActivityTicker.interval])

        ticker.scenePhaseChanged(to: .background)
        XCTAssertFalse(ticker.isRunning)
        XCTAssertEqual(scheduler.stopCount, 1)
        XCTAssertFalse(scheduler.isScheduled)

        // `.inactive` — the app switcher, an incoming call — stops too. There is
        // nothing to reconcile for a screen nobody is looking at.
        ticker.scenePhaseChanged(to: .active)
        ticker.scenePhaseChanged(to: .inactive)
        XCTAssertFalse(ticker.isRunning)
        XCTAssertEqual(scheduler.stopCount, 2)
    }

    func testRepeatedActivePhasesDoNotStackTimers() {
        // Two schedulers running would double the poll rate for a phone that
        // merely came back to the foreground twice.
        let scheduler = FakeScheduler()
        let ticker = LiveActivityTicker(scheduler: scheduler)

        ticker.scenePhaseChanged(to: .active)
        ticker.scenePhaseChanged(to: .active)
        ticker.scenePhaseChanged(to: .active)

        XCTAssertEqual(scheduler.startedIntervals.count, 1)
    }

    func testStoppingWhenAlreadyStoppedDoesNothing() {
        let scheduler = FakeScheduler()
        let ticker = LiveActivityTicker(scheduler: scheduler)
        ticker.scenePhaseChanged(to: .background)
        XCTAssertEqual(scheduler.stopCount, 0)
    }
}
