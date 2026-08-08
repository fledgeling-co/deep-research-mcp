import XCTest
@testable import DossierKit

/// The Activity must end when the run settles — and, more importantly, when
/// nobody is left alive to say that it has.
///
/// The brief names one failure to design against: a Live Activity still showing
/// "running" an hour after the run died. These tests assert the property
/// directly rather than testing the happy paths and hoping.
final class ActivityLifecycleTests: XCTestCase {

    private let epoch = Date(timeIntervalSince1970: 1_770_000_000)

    private func millis(_ date: Date) -> Int { Int(date.timeIntervalSince1970 * 1000) }

    private func run(
        id: String = "r1",
        state: WidgetSnapshot.RunState = .running,
        startedAgo: TimeInterval = 60
    ) -> WidgetSnapshot.Run {
        WidgetSnapshot.Run(
            id: id,
            title: "Vector DB memory claims, vendor by vendor",
            runner: "panel of 5",
            startedAtMillis: millis(epoch.addingTimeInterval(-startedAgo)),
            state: state,
            costLowUsd: 3, costHighUsd: 7,
            running: 2, done: 2, retrying: 1
        )
    }

    private func snapshot(
        runs: [WidgetSnapshot.Run],
        writtenAgo: TimeInterval = 2
    ) -> WidgetSnapshot {
        WidgetSnapshot(
            updatedAtMillis: millis(epoch.addingTimeInterval(-writtenAgo)),
            machineName: "Studio Mac",
            runs: runs
        )
    }

    // MARK: - The ordinary path

    func testStartsWhenARunIsLiveAndNoActivityExists() {
        let directive = ActivityLifecycle.directive(
            for: snapshot(runs: [run()]), activeActivityRunId: nil, now: epoch
        )
        XCTAssertEqual(directive, .start(runId: "r1"))
    }

    func testUpdatesWhileTheRunStaysLive() {
        let directive = ActivityLifecycle.directive(
            for: snapshot(runs: [run()]), activeActivityRunId: "r1", now: epoch
        )
        XCTAssertEqual(directive, .update(runId: "r1"))
    }

    func testNoRunMeansNoActivity() {
        XCTAssertEqual(
            ActivityLifecycle.directive(for: snapshot(runs: []), now: epoch),
            .none
        )
    }

    // MARK: - Settling, including the three the brief names

    func testEndsOnEverySettledState() {
        let cases: [(WidgetSnapshot.RunState, ActivityLifecycle.Settlement)] = [
            (.done, .done), (.failed, .failed), (.cancelled, .cancelled),
        ]
        for (state, settlement) in cases {
            let directive = ActivityLifecycle.directive(
                for: snapshot(runs: [run(state: state)]),
                activeActivityRunId: "r1", now: epoch
            )
            XCTAssertEqual(
                directive,
                .end(runId: "r1", settlement: settlement,
                     dismissal: ActivityLifecycle.dismissal(for: settlement)),
                "\(state) must end the Activity"
            )
        }
    }

    func testABudgetRefusalEndsAnActivityThatNoSnapshotCanDescribe() {
        // A refusal happens before the run exists, so there is no snapshot row
        // to derive it from. This is the only path that can end that Activity.
        XCTAssertEqual(
            ActivityLifecycle.directiveForBudgetRefusal(activityRunId: "r-optimistic"),
            .end(runId: "r-optimistic", settlement: .refusedForBudget,
                 dismissal: .after(ActivityLifecycle.settledLinger))
        )
    }

    // MARK: - The watchdogs — the reason this file exists

    func testAStaleWriterEndsALiveRunAsStalled() {
        // The Mac slept. The run still says "running" and always will.
        let snap = snapshot(runs: [run()], writtenAgo: ActivityLifecycle.stallDeadline + 1)
        XCTAssertEqual(
            ActivityLifecycle.directive(for: snap, activeActivityRunId: "r1", now: epoch),
            .end(runId: "r1", settlement: .stalled,
                 dismissal: .after(ActivityLifecycle.settledLinger))
        )
    }

    func testAFreshWriterAboutAWedgedRunStillEndsAtTheCeiling() {
        // The second watchdog's whole reason: the writer is alive and the
        // snapshot is seconds old, so every freshness check passes — while the
        // run underneath has been "live" for longer than any run can be.
        let snap = snapshot(
            runs: [run(startedAgo: ActivityLifecycle.absoluteCeiling + 1)],
            writtenAgo: 1
        )
        XCTAssertEqual(
            ActivityLifecycle.staleness(ofSnapshotUpdatedAtMillis: snap.updatedAtMillis, now: epoch),
            .fresh,
            "precondition: the snapshot itself is fresh, so only the ceiling can catch this"
        )
        XCTAssertEqual(
            ActivityLifecycle.directive(for: snap, activeActivityRunId: "r1", now: epoch),
            .end(runId: "r1", settlement: .stalled,
                 dismissal: .after(ActivityLifecycle.settledLinger))
        )
    }

    func testARunThatVanishedFromTheSnapshotIsEndedRatherThanOrphaned() {
        XCTAssertEqual(
            ActivityLifecycle.directive(
                for: snapshot(runs: [run(id: "r2")]), activeActivityRunId: "r1", now: epoch
            ),
            .end(runId: "r1", settlement: .stalled,
                 dismissal: .after(ActivityLifecycle.settledLinger))
        )
    }

    /// The property, asserted directly: **no** input produces a directive that
    /// claims the run is still going once either deadline has passed.
    ///
    /// This is the test that would have failed on the original bug. It sweeps
    /// every run state and a range of ages rather than checking the two cases
    /// above, because the failure mode is a path somebody adds later.
    func testNoInputEverClaimsARunIsStillGoingPastADeadline() {
        let ages: [TimeInterval] = [
            ActivityLifecycle.stallDeadline + 1,
            ActivityLifecycle.stallDeadline * 2,
            60 * 60,
            24 * 60 * 60,
        ]
        for state in [WidgetSnapshot.RunState.running, .retrying, .paused] {
            for writtenAgo in ages {
                for active in [nil, "r1"] as [String?] {
                    let directive = ActivityLifecycle.directive(
                        for: snapshot(runs: [run(state: state)], writtenAgo: writtenAgo),
                        activeActivityRunId: active, now: epoch
                    )
                    XCTAssertFalse(
                        directive.assertsStillRunning,
                        "state \(state) at snapshot age \(writtenAgo)s (active: \(String(describing: active))) claimed the run was still going"
                    )
                }
            }
        }

        for elapsed: TimeInterval in [ActivityLifecycle.absoluteCeiling + 1, 4 * 60 * 60] {
            for state in [WidgetSnapshot.RunState.running, .retrying, .paused] {
                let directive = ActivityLifecycle.directive(
                    for: snapshot(runs: [run(state: state, startedAgo: elapsed)], writtenAgo: 1),
                    activeActivityRunId: "r1", now: epoch
                )
                XCTAssertFalse(
                    directive.assertsStillRunning,
                    "a \(state) run \(elapsed)s old with a fresh writer claimed to be still going"
                )
            }
        }
    }

    // MARK: - Paused

    func testPausedHoldsTheActivityRatherThanEndingIt() {
        let directive = ActivityLifecycle.directive(
            for: snapshot(runs: [run(state: .paused)]), activeActivityRunId: "r1", now: epoch
        )
        XCTAssertEqual(directive, .update(runId: "r1"), "a paused run can resume; it is not settled")
    }

    func testPausedIsStillWatchdogged() {
        let snap = snapshot(
            runs: [run(state: .paused)], writtenAgo: ActivityLifecycle.stallDeadline + 1
        )
        XCTAssertEqual(
            ActivityLifecycle.phase(
                of: snap.runs[0], snapshotUpdatedAtMillis: snap.updatedAtMillis, now: epoch
            ),
            .settled(.stalled)
        )
    }

    // MARK: - Dismissal

    func testOnlyAUserCancelDismissesImmediately() {
        XCTAssertEqual(ActivityLifecycle.dismissal(for: .cancelled), .immediate)
        for settlement: ActivityLifecycle.Settlement in [.done, .failed, .stalled, .refusedForBudget] {
            XCTAssertEqual(
                ActivityLifecycle.dismissal(for: settlement),
                .after(ActivityLifecycle.settledLinger),
                "\(settlement) must stay on screen long enough to be read"
            )
        }
    }

    func testTheLingerIsBoundedWellInsideTheSystemDefault() {
        // ActivityKit's own default is four hours, which is the stuck-Activity
        // failure with system approval.
        XCTAssertLessThan(ActivityLifecycle.settledLinger, 4 * 60 * 60)
    }

    // MARK: - Staleness

    func testStalenessIsStatedRatherThanShownAsCurrent() {
        XCTAssertEqual(
            ActivityLifecycle.staleness(
                ofSnapshotUpdatedAtMillis: millis(epoch.addingTimeInterval(-5)), now: epoch
            ),
            .fresh
        )
        let stale = ActivityLifecycle.staleness(
            ofSnapshotUpdatedAtMillis: millis(epoch.addingTimeInterval(-240)), now: epoch
        )
        XCTAssertEqual(stale, .stale(age: 240))
        XCTAssertEqual(stale.note, "data 4m old")
        XCTAssertEqual(ActivityLifecycle.staleness(ofSnapshotUpdatedAtMillis: 0, now: epoch), .never)
        XCTAssertEqual(ActivityLifecycle.Staleness.never.note, "not connected")
        XCTAssertNil(ActivityLifecycle.Staleness.fresh.note)
    }

    func testAFutureSnapshotIsClockSkewNotStaleness() {
        XCTAssertEqual(
            ActivityLifecycle.staleness(
                ofSnapshotUpdatedAtMillis: millis(epoch.addingTimeInterval(600)), now: epoch
            ),
            .fresh
        )
    }

    func testTheStaleWindowDoesNotEndAnything() {
        // Crossing `staleWindow` changes what a surface says; only
        // `stallDeadline` ends an Activity. Confusing the two would kill a
        // healthy run 30 seconds in.
        let snap = snapshot(runs: [run()], writtenAgo: ActivityLifecycle.staleWindow + 1)
        XCTAssertEqual(
            ActivityLifecycle.directive(for: snap, activeActivityRunId: "r1", now: epoch),
            .update(runId: "r1")
        )
        XCTAssertLessThan(ActivityLifecycle.staleWindow, ActivityLifecycle.stallDeadline)
    }
}

/// The progress type is the design rule. These assert what it cannot say.
final class RunProgressViewTests: XCTestCase {

    func testTheClockMatchesTheMocksAndGrowsAnHourSegment() {
        XCTAssertEqual(RunProgressView(elapsed: 724, running: 2, done: 2, retrying: 1).clock, "12:04")
        XCTAssertEqual(RunProgressView(elapsed: 0, running: 0, done: 0, retrying: 0).clock, "0:00")
        XCTAssertEqual(RunProgressView(elapsed: 3724, running: 1, done: 0, retrying: 0).clock, "1:02:04")
        XCTAssertEqual(RunProgressView(elapsed: -5, running: 0, done: 0, retrying: 0).clock, "0:00")
    }

    func testMemberLinesDropZeroesExactlyAsTheMockWritesThem() {
        let full = RunProgressView(elapsed: 724, running: 2, done: 2, retrying: 1)
        XCTAssertEqual(full.memberLine, "2 running · 2 done · 1 retrying")
        XCTAssertEqual(full.shortMemberLine, "2 running · 1 retrying")
        XCTAssertEqual(full.doneOfMembers, "2 of 5 done")

        let starting = RunProgressView(elapsed: 1, running: 0, done: 0, retrying: 0)
        XCTAssertEqual(starting.memberLine, "starting", "never an empty line")
        XCTAssertEqual(starting.shortMemberLine, "starting")
    }

    /// The percentage rule is a property of the type, not of the call sites.
    ///
    /// `RunProgressView` has four stored properties and none of them is a
    /// fraction. A view cannot render a percentage from it because there is
    /// nothing to render one from — the same discipline that gives
    /// `BudgetMeterStyle` no red case.
    func testTheTypeCannotExpressAPercentage() {
        let mirror = Mirror(reflecting: RunProgressView(elapsed: 724, running: 2, done: 2, retrying: 1))
        let names = mirror.children.compactMap(\.label).sorted()
        XCTAssertEqual(names, ["done", "elapsed", "retrying", "running"])
        for child in mirror.children where child.label != "elapsed" {
            XCTAssertTrue(
                child.value is Int,
                "\(child.label ?? "?") is not an Int — a fractional field is how a fake percentage gets in"
            )
        }
    }
}
