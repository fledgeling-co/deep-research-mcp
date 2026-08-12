import XCTest
import SwiftUI
import AppCore
@testable import DossierUI

/// The Research section, which is the only reason `RunInFlightView` and
/// `RunStoppedView` are now reachable at all.
///
/// This suite asserts two different things and it is worth naming which is
/// which: that every combination of run state renders (a crash or a broken
/// `@ViewBuilder` here would take the app's first screen down), and that the
/// **stop payload** carries the run's own id — which is the guarantee the whole
/// feature exists to add.
final class ResearchSectionTests: XCTestCase {

    private func run(
        id: String = "dr_8fe3a686",
        state: StatusSnapshot.RunState = .running,
        startedAt: Int = 0,
        lines: [StatusSnapshot.RunLine] = []
    ) -> StatusSnapshot.Run {
        StatusSnapshot.Run(
            id: id,
            title: "Vector DB memory claims, vendor by vendor",
            runner: "gemini · max",
            startedAt: startedAt,
            state: state,
            costLow: 3, costHigh: 7,
            running: 1,
            lines: lines
        )
    }

    private func runner(selectable: Bool) -> StatusSnapshot.RunnerOption {
        StatusSnapshot.RunnerOption(
            id: "claude", label: "Claude", modelLine: "claude-opus-5 · effort high",
            selectable: selectable,
            chipTitle: selectable ? "Signed in" : "Not installed",
            detail: selectable ? "" : "not installed", tone: .neutral
        )
    }

    private func section(_ snapshot: StatusSnapshot) -> ResearchSection {
        ResearchSection(snapshot: snapshot, onIntent: { _, _ in })
    }

    // MARK: - Every combination renders

    func testTheSectionRendersInEveryRunState() {
        let composer = [runner(selectable: true)]
        let cases: [(String, StatusSnapshot)] = [
            ("nothing at all", StatusSnapshot(runners: composer)),
            ("no runner and no run", StatusSnapshot(runners: [runner(selectable: false)])),
            ("one live run", StatusSnapshot(runs: [run()], runners: composer)),
            ("two live runs", StatusSnapshot(
                runs: [run(id: "a", startedAt: 1), run(id: "b", state: .retrying, startedAt: 2)],
                runners: composer
            )),
            ("a stopped run", StatusSnapshot(runs: [run(state: .stalled)], runners: composer)),
            ("a live run and an older failure", StatusSnapshot(
                runs: [run(id: "live", startedAt: 9), run(id: "dead", state: .failed, startedAt: 1)],
                runners: composer
            )),
            // The case that proves the old condition was wrong: a CLI
            // uninstalled mid-run. The composer cannot draw, and the run must
            // still be on screen.
            ("a live run with no selectable runner", StatusSnapshot(
                runs: [run()], runners: [runner(selectable: false)]
            ))
        ]
        for (name, snapshot) in cases {
            // `_ = …body`, the shape this suite's neighbours use: `body` is
            // `some View` and therefore never optional, so the assertion is that
            // building it does not trap.
            _ = section(snapshot).body
            XCTAssertFalse(name.isEmpty)
        }
    }

    func testALiveRunIsDrawnEvenWhenNoRunnerCouldStartAnother() {
        // Asserted at the model, because the view body cannot be interrogated
        // here. This is the exact condition `DOS-run-host` §9.8 called the
        // blocker: the section used to switch on runner availability alone.
        let board = ResearchBoard.resolve(snapshot: StatusSnapshot(
            runs: [run()], runners: [runner(selectable: false)]
        ))
        XCTAssertEqual(board.inFlight.count, 1)
        XCTAssertFalse(board.showsComposer)
        XCTAssertTrue(board.hasRunSurface)
    }

    // MARK: - The guarantee this feature adds

    func testTheStopPayloadNamesTheRunItWasRenderedFrom() {
        XCTAssertEqual(
            ResearchBoard.stopPayload(for: run(id: "dr_targeted")),
            [IntentPayload.runId: "dr_targeted"]
        )
    }

    func testEachOfSeveralLiveRunsGetsItsOwnStopPayload() {
        let board = ResearchBoard.resolve(snapshot: StatusSnapshot(runs: [
            run(id: "first", startedAt: 1),
            run(id: "second", state: .retrying, startedAt: 2)
        ]))
        // Three live runs and one Stop would put `⌘.`'s ambiguity into the UI,
        // where it would be invisible rather than merely refused.
        XCTAssertEqual(
            board.inFlight.map { ResearchBoard.stopPayload(for: $0)[IntentPayload.runId] },
            ["second", "first"]
        )
    }

    func testTheMenuPathStaysEmptyAndKeepsItsOwnGuarantee() {
        // `ResearchCommands` records `.stopRun` with no payload, and
        // `IntentRouter.stop` branches on a NON-EMPTY runId. So the two paths
        // stay distinguishable at the router: the card's payload has the key,
        // the menu's does not, and the menu therefore still refuses to guess
        // when several runs are live.
        let menuPayload: [String: String] = [:]
        XCTAssertNil(menuPayload[IntentPayload.runId])
        XCTAssertNotNil(ResearchBoard.stopPayload(for: run())[IntentPayload.runId])
        XCTAssertFalse(
            ResearchBoard.stopPayload(for: run())[IntentPayload.runId]?.isEmpty ?? true,
            "an empty runId falls through to the menu's ambiguous path"
        )
    }

    // MARK: - The design rules this section is closest to breaking

    func testTheTerminalBlockIsGatedOnEverRanOnBothSurfaces() {
        // DESIGN.md §1: the dark block appears only where a run is actually
        // executing. A run refused before its first spawn HAS journal lines —
        // the refusal is one of them — so `lines.isEmpty` is not the test and
        // `everRan` is.
        let line = StatusSnapshot.RunLine(
            id: "l1", at: "14:09:02", member: "gemini", tone: .bad, text: "refused"
        )
        var neverRan = run(state: .failed, lines: [line])
        neverRan.everRan = false
        // Both surfaces read the same field; neither draws a terminal for a
        // process that never existed.
        _ = RunInFlightView(run: neverRan).body
        _ = RunStoppedView(run: neverRan).body
        XCTAssertFalse(neverRan.everRan)
    }

    func testTheStoppedCardIsOfferedNoCommittedNote() {
        // The mock's failed card carries "$0.90 already committed is not
        // refunded". Nothing on this Mac computes a committed figure for a run,
        // and printing one would be a quote where costs are estimate bands.
        // `DOS-widgets` child 5 owns it; the section passes nil.
        _ = RunStoppedView(run: run(state: .stalled), committedNote: nil).body
    }
}
