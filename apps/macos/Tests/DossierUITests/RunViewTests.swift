import XCTest
import SwiftUI
import AppCore
@testable import DossierUI

/// The run surfaces, against the design rules they are easiest to break.
final class RunViewTests: XCTestCase {

    private func run(
        state: StatusSnapshot.RunState = .running,
        lines: [StatusSnapshot.RunLine] = [],
        running: Int = 1, done: Int = 0, retrying: Int = 0,
        costLow: Decimal? = 3, costHigh: Decimal? = 7
    ) -> StatusSnapshot.Run {
        StatusSnapshot.Run(
            id: "run_8fe3a686",
            title: "Vector DB memory claims, vendor by vendor",
            runner: "panel · gemini max + 4 free CLIs",
            startedAt: 0,
            state: state,
            costLow: costLow, costHigh: costHigh,
            running: running, done: done, retrying: retrying,
            lines: lines
        )
    }

    // MARK: - The terminal block's inks

    func testTheTerminalInksAreLegibleOnTheBlockInBothSchemes() {
        // The block is dark in BOTH schemes, so its tones cannot be the ordinary
        // paper-ground semantics. Measured rather than asserted by name.
        for palette in [Palette(scheme: .light), Palette(scheme: .dark)] {
            let ground = palette.terminalGround
            for (name, ink) in [
                ("terminalInk", palette.terminalInk),
                ("terminalGood", palette.terminalGood),
                ("terminalBad", palette.terminalBad),
                ("terminalEmphasis", palette.terminalEmphasis),
                ("terminalDim", palette.terminalDim),
            ] {
                let ratio = ink.contrastRatio(against: ground)
                XCTAssertGreaterThanOrEqual(
                    ratio, 4.5,
                    "\(name) measured \(ratio) on the \(palette.scheme.rawValue) terminal ground"
                )
            }
        }
    }

    func testTheOrdinarySemanticGreenWouldFailInsideTheBlock() {
        // The negative control for the rule above, and the reason the block has
        // its own tokens: reaching for `semantic(.ok)` to paint `done` green
        // looks right in dark and is unreadable in the default light scheme.
        let light = Palette(scheme: .light)
        let ratio = light.semantic(.ok).contrastRatio(against: light.terminalGround)
        XCTAssertLessThan(
            ratio, 4.5,
            "the light --ok became legible on the terminal ground; the block's own tokens may be redundant now"
        )
    }

    // MARK: - No percentage

    func testNoRunSurfaceCanRenderAPercentage() {
        // DESIGN.md §5. `RunProgress` has no field that could supply one, so this
        // asserts the shape rather than scraping a rendered string.
        let progress = run().progress(now: Date(timeIntervalSince1970: 724))
        let mirror = Mirror(reflecting: progress)
        let labels = mirror.children.compactMap(\.label)
        XCTAssertEqual(labels.sorted(), ["done", "elapsed", "retrying", "running"])
        for label in labels {
            XCTAssertFalse(label.lowercased().contains("percent"), label)
            XCTAssertFalse(label.lowercased().contains("fraction"), label)
        }
    }

    func testElapsedRendersTheMockSNumbers() {
        XCTAssertEqual(ElapsedFormat.clock(724), "12:04")
        XCTAssertEqual(ElapsedFormat.words(221), "3m 41s")
        XCTAssertEqual(ElapsedFormat.words(252), "4m 12s")
    }

    // MARK: - Cost is a band

    func testACostIsABandOrItIsFreeAndNeverAQuote() {
        XCTAssertEqual(run(costLow: 3, costHigh: 7).costBand.formatted, "~$3–7")
        XCTAssertEqual(run(costLow: nil, costHigh: nil).costBand.formatted, "$0")
        // A half-filled band cannot become a single number.
        XCTAssertEqual(run(costLow: 3, costHigh: nil).costBand, .free)
    }

    // MARK: - The block appears only where a run executes

    func testTheTerminalBlockCannotBeBuiltWithoutARun() {
        // The block takes a `StatusSnapshot.Run`, not a list of strings, so the
        // decorative use DESIGN.md warns about cannot be written. Asserted by
        // reflection over the initialiser's stored properties.
        let block = RunTerminalBlock(run: run(), header: "research_status")
        let labels = Mirror(reflecting: block).children.compactMap(\.label)
        XCTAssertTrue(labels.contains("run"), "the block stopped requiring a run")
    }

    // MARK: - Views build

    func testEveryRunSurfaceBuildsItsBody() {
        // `swift build` compiles the views; this proves each body actually
        // evaluates, which catches a crash in a computed property that the
        // compiler cannot see.
        let lines = [
            StatusSnapshot.RunLine(id: "1", at: "14:09:02", member: "", tone: .warn, text: "panel reserved"),
            StatusSnapshot.RunLine(id: "2", at: "14:09:04", member: "gemini", tone: .good, text: "running"),
            StatusSnapshot.RunLine(id: "3", at: "14:19:20", member: "grok-cli", tone: .bad, text: "retrying 2 of 30"),
        ]
        let live = run(lines: lines, running: 2, done: 2, retrying: 1)

        _ = RunInFlightView(run: live, now: Date(timeIntervalSince1970: 724)).body
        _ = RunTerminalBlock(run: live, header: "research_status · run_8fe3a686").body
        _ = RunStoppedView(
            run: run(state: .stalled, lines: lines),
            committedNote: "$0.90 already committed is not refunded."
        ).body
        _ = RunsPausedView(pausedCount: 2).body

        var answer = "Choosing a vector store."
        let binding = Binding(get: { answer }, set: { answer = $0 })
        _ = ClarifyingQuestionView(
            question: StatusSnapshot.RunQuestion(
                id: "q1", ordinal: 2, total: 4,
                prompt: "What decision does this inform, and for whom?",
                helpText: "This becomes decisionContext.",
                field: "decisionContext",
                alsoSentTo: "Also sent to · iPhone (Luke) · answered there, it continues here"
            ),
            answer: binding
        ).body
    }

    // MARK: - Stopped states

    func testStalledIsLabelledStalledRatherThanFailed() {
        // The brief requires stalled reported distinctly, and the mock draws it
        // as its own chip.
        XCTAssertEqual(RunStoppedView(run: run(state: .stalled)).label, "Stalled")
        XCTAssertEqual(RunStoppedView(run: run(state: .failed)).label, "Failed")
        XCTAssertEqual(RunStoppedView(run: run(state: .cancelled)).label, "Stopped")
        _ = RunStoppedView(run: run(state: .stalled)).body
        _ = RunStoppedView(run: run(state: .failed)).body
    }

    func testAnUnrecognisedStateSaysSoRatherThanGuessing() {
        // A status file from a newer build decodes its unknown state to
        // `.unrecognised`; the surface states that rather than picking one that
        // looks close.
        XCTAssertEqual(RunStoppedView(run: run(state: .unrecognised)).label, "State not recognised")
        _ = RunStoppedView(run: run(state: .unrecognised)).body
    }
}
