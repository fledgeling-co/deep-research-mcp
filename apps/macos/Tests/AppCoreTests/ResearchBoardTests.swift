import XCTest
@testable import AppCore

/// The switch `DOS-run-host` §9.8 named as the blocker, over every state a run
/// can be in and both of the exclusions that keep one event from being drawn
/// twice.
///
/// The rules under test are exclusions as much as inclusions, which is why they
/// live in a model rather than in a `&&` in a view body: four of the nine cases
/// below assert that something is **not** drawn, and a condition in a `body`
/// could not have carried the reason.
final class ResearchBoardTests: XCTestCase {

    private func run(
        id: String = "dr_1",
        state: StatusSnapshot.RunState,
        startedAt: Int = 1_000,
        refusal: RunRefusal? = nil
    ) -> StatusSnapshot.Run {
        StatusSnapshot.Run(
            id: id, title: "Vector DB memory claims", runner: "gemini · max",
            startedAt: startedAt, state: state, refusal: refusal
        )
    }

    private func snapshot(
        runs: [StatusSnapshot.Run] = [],
        runners: [StatusSnapshot.RunnerOption] = []
    ) -> StatusSnapshot {
        StatusSnapshot(runs: runs, runners: runners)
    }

    private func runner(selectable: Bool) -> StatusSnapshot.RunnerOption {
        StatusSnapshot.RunnerOption(
            id: "claude", label: "Claude", modelLine: "claude-opus-5 · effort high",
            selectable: selectable,
            chipTitle: selectable ? "Signed in" : "Not installed",
            detail: selectable ? "" : "not installed", tone: .neutral
        )
    }

    // MARK: - A1: nothing running draws no run surface at all

    func testAnEmptySnapshotDrawsNeitherCard() {
        let board = ResearchBoard.resolve(snapshot: snapshot())
        XCTAssertTrue(board.inFlight.isEmpty)
        XCTAssertNil(board.stopped)
        XCTAssertFalse(board.hasRunSurface)
        // The pre-existing behaviour, unchanged: no runner, no composer.
        XCTAssertFalse(board.showsComposer)
    }

    // MARK: - A2/A5: live runs, one card each, newest first

    func testARunningRunIsInFlight() {
        let board = ResearchBoard.resolve(snapshot: snapshot(runs: [run(state: .running)]))
        XCTAssertEqual(board.inFlight.map(\.id), ["dr_1"])
        XCTAssertTrue(board.hasRunSurface)
    }

    func testRetryingIsLiveBecauseItIsAWarningNotAFailure() {
        let board = ResearchBoard.resolve(snapshot: snapshot(runs: [run(state: .retrying)]))
        XCTAssertEqual(board.inFlight.map(\.id), ["dr_1"])
        XCTAssertNil(board.stopped, "a retrying run has not stopped")
    }

    func testSeveralLiveRunsEachGetTheirOwnCardNewestFirst() {
        let board = ResearchBoard.resolve(snapshot: snapshot(runs: [
            run(id: "old", state: .running, startedAt: 1_000),
            run(id: "new", state: .retrying, startedAt: 3_000),
            run(id: "mid", state: .running, startedAt: 2_000)
        ]))
        // Three cards, because three Stops each carrying their own id is the
        // whole reason the targeted path exists. One card for three runs would
        // put `⌘.`'s ambiguity back, invisibly.
        XCTAssertEqual(board.inFlight.map(\.id), ["new", "mid", "old"])
    }

    // MARK: - A6: what counts as stopped, and what does not

    func testEveryStateThatStoppedWithoutAReportDrawsTheStoppedCard() {
        for state in [StatusSnapshot.RunState.stalled, .failed, .cancelled, .unrecognised] {
            let board = ResearchBoard.resolve(snapshot: snapshot(runs: [run(state: state)]))
            XCTAssertEqual(board.stopped?.id, "dr_1", "\(state) should draw a stopped card")
            XCTAssertTrue(board.inFlight.isEmpty, "\(state) is not live")
        }
    }

    func testUnrecognisedIsDrawnRatherThanDisappearing() {
        // `RunState.unrecognised` is written by a newer sibling than this build
        // knows. The enum's own rule is that surfaces state it rather than guess,
        // and `RunStoppedView.label` answers "State not recognised". Leaving it
        // unrouted would delete the run from the app, which is the worse lie.
        let board = ResearchBoard.resolve(snapshot: snapshot(runs: [run(state: .unrecognised)]))
        XCTAssertEqual(board.stopped?.id, "dr_1")
    }

    func testDoneDrawsNothingBecauseTheReportsSectionHasIt() {
        let board = ResearchBoard.resolve(snapshot: snapshot(runs: [run(state: .done)]))
        XCTAssertNil(board.stopped)
        XCTAssertTrue(board.inFlight.isEmpty)
    }

    func testPausedAndAwaitingAnswerHaveNotStopped() {
        // Their surfaces are `RunsPausedView` and `ClarifyingQuestionView`, both
        // deferred children with named owners. Drawing either as "stopped" would
        // tell somebody a run is over while it is waiting.
        for state in [StatusSnapshot.RunState.paused, .awaitingAnswer] {
            let board = ResearchBoard.resolve(snapshot: snapshot(runs: [run(state: state)]))
            XCTAssertNil(board.stopped, "\(state) has not stopped")
            XCTAssertTrue(board.inFlight.isEmpty, "\(state) is not live")
            XCTAssertFalse(board.hasRunSurface, "\(state) draws no run surface yet")
        }
    }

    func testARefusedRunIsLeftToTheRefusalCard() {
        // `NewResearchView` already draws `RefusalCard` for
        // `snapshot.lastRunRefusal`, directly below this one. Two cards for one
        // event, and the more specific card is the other one — it names the
        // provider and the reset date, which `RunStoppedView` cannot.
        let refused = run(
            state: .failed,
            refusal: RunRefusal(
                headline: "This run would exceed the Gemini budget",
                detail: "Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.",
                providerId: "gemini", providerLabel: "Gemini", resetLabel: "1 Sep"
            )
        )
        let board = ResearchBoard.resolve(snapshot: snapshot(runs: [refused]))
        XCTAssertNil(board.stopped)
        XCTAssertFalse(board.hasRunSurface)
    }

    // MARK: - A7: dismissal

    func testAcknowledgingTheStoppedRunSuppressesItsCard() {
        let snap = snapshot(runs: [run(id: "dr_x", state: .stalled)])
        XCTAssertEqual(ResearchBoard.resolve(snapshot: snap).stopped?.id, "dr_x")
        XCTAssertNil(
            ResearchBoard.resolve(snapshot: snap, acknowledgedStoppedRunId: "dr_x").stopped
        )
    }

    func testAcknowledgingOneRunDoesNotSuppressAnother() {
        let snap = snapshot(runs: [run(id: "dr_x", state: .stalled)])
        XCTAssertEqual(
            ResearchBoard.resolve(snapshot: snap, acknowledgedStoppedRunId: "dr_other").stopped?.id,
            "dr_x"
        )
    }

    func testTheMostRecentFailureIsTheOneDrawn() {
        let board = ResearchBoard.resolve(snapshot: snapshot(runs: [
            run(id: "older", state: .failed, startedAt: 1_000),
            run(id: "newest", state: .cancelled, startedAt: 9_000),
            run(id: "middle", state: .stalled, startedAt: 5_000)
        ]))
        XCTAssertEqual(board.stopped?.id, "newest")
    }

    // MARK: - A2: a live run and a settled one are different runs

    func testALiveRunAndAnOlderFailureAreBothDrawn() {
        let board = ResearchBoard.resolve(snapshot: snapshot(runs: [
            run(id: "live", state: .running, startedAt: 9_000),
            run(id: "dead", state: .failed, startedAt: 1_000)
        ]))
        XCTAssertEqual(board.inFlight.map(\.id), ["live"])
        XCTAssertEqual(board.stopped?.id, "dead")
    }

    // MARK: - A2: the composer condition, moved not restated

    func testTheComposerAppearsWhenAnyRunnerIsSelectable() {
        XCTAssertTrue(
            ResearchBoard.resolve(snapshot: snapshot(runners: [
                runner(selectable: false), runner(selectable: true)
            ])).showsComposer
        )
        XCTAssertFalse(
            ResearchBoard.resolve(snapshot: snapshot(runners: [
                runner(selectable: false)
            ])).showsComposer
        )
    }

    func testALiveRunIsDrawnEvenWhenNoRunnerCanStartAnother() {
        // A CLI uninstalled mid-run. The run is still executing and the section
        // must still say so — which is precisely the failure of switching on
        // runner availability alone.
        let board = ResearchBoard.resolve(snapshot: snapshot(
            runs: [run(state: .running)],
            runners: [runner(selectable: false)]
        ))
        XCTAssertEqual(board.inFlight.count, 1)
        XCTAssertFalse(board.showsComposer)
    }

    // MARK: - A9: the accent budget, over the composition rather than one card

    func testTheAccentBudgetIsExactlyOneInEveryComposition() {
        // DESIGN.md §7 is a per-VIEWPORT rule, and this section is the only
        // place in the app that stacks several mock frames into one viewport —
        // which makes the composition, not any single card, the thing to assert.
        let compositions: [(String, StatusSnapshot)] = [
            ("nothing", snapshot(runners: [runner(selectable: true)])),
            ("first run, no runner", snapshot(runners: [runner(selectable: false)])),
            ("one live run", snapshot(
                runs: [run(state: .running)], runners: [runner(selectable: true)]
            )),
            ("two live runs and a failure", snapshot(
                runs: [
                    run(id: "a", state: .running, startedAt: 3),
                    run(id: "b", state: .retrying, startedAt: 2),
                    run(id: "c", state: .failed, startedAt: 1)
                ],
                runners: [runner(selectable: true)]
            )),
            ("a live run with no runner left", snapshot(
                runs: [run(state: .running)], runners: [runner(selectable: false)]
            ))
        ]
        for (name, snap) in compositions {
            let budget = ResearchBoard.resolve(snapshot: snap).accentBudget
            XCTAssertTrue(budget.isWithinBudget, "\(name) spends more than one filled red")
            XCTAssertTrue(budget.isFullySpent, "\(name) should spend exactly one")
            // Never the run surface: three run cards on screen add nothing.
            XCTAssertEqual(budget.filledRedMoments, ["Start research"], "\(name)")
        }
    }
}
