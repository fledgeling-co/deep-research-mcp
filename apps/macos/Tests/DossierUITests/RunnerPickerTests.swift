import XCTest
import AppCore
import DossierRunners
@testable import DossierUI

/// The picker's design-rule obligations, asserted as decisions rather than by
/// rendering. A SwiftUI body is not an oracle — the same reason `ShellPolicies`
/// exists in `AppCore`.
final class RunnerPickerTests: XCTestCase {
    private func status(_ descriptor: RunnerDescriptor, _ state: RunnerState) -> RunnerStatus {
        RunnerStatus(
            descriptor: descriptor,
            state: state,
            resolvedPath: URL(fileURLWithPath: "/opt/homebrew/bin/x"),
            version: "test"
        )
    }

    // MARK: - one proof-red FILLED moment per viewport

    /// The picker claims none of the budget. On the mock's "New research" screen
    /// the one filled red is `Start research`, which belongs to the host.
    func testThePickerSpendsNoRedFill() {
        let budget = RunnerPicker.accentBudget
        XCTAssertEqual(budget.filledRedMoments, [])
        XCTAssertTrue(budget.isWithinBudget)
        XCTAssertFalse(budget.isFullySpent)
    }

    /// The host screen may then spend its one, and still be within budget.
    func testTheHostScreenCanStillSpendItsOneRed() {
        var budget = RunnerPicker.accentBudget
        budget.declareFilledRed("Start research")
        XCTAssertTrue(budget.isWithinBudget)
        XCTAssertTrue(budget.isFullySpent)
    }

    // MARK: - an unavailable runner stays visible, disabled, with the reason

    func testEveryStateIsDimmedRatherThanHiddenAndNoneIsRemoved() {
        let states: [RunnerState] = [
            .ready,
            .presentUnauthed,
            .absent,
            .ambiguous(.versionDoesNotIdentify(reported: "2026.07.17-3e2a980")),
            .ambiguous(.versionProbeTimedOut(milliseconds: 4_000)),
        ]
        for state in states {
            let row = status(RunnerCatalogue.cursor, state)
            let opacity = RunnerRowPresentation.opacity(selectable: row.isSelectable)
            // Never zero, and never absent from the list.
            XCTAssertGreaterThan(opacity, 0)
            XCTAssertFalse(row.availability.isHidden)
            if state != .ready {
                XCTAssertEqual(opacity, RunnerRowPresentation.dimmed)
                XCTAssertFalse(row.detail.isEmpty)
            }
        }
    }

    /// The mock's disabled row is `opacity:.55`.
    func testTheDimmedOpacityIsTheMocks() {
        XCTAssertEqual(RunnerRowPresentation.dimmed, 0.55, accuracy: 0.0001)
        XCTAssertEqual(RunnerRowPresentation.opacity(selectable: true), 1, accuracy: 0.0001)
    }

    /// State is never carried by colour alone: every chip has a label, and the tone
    /// only ever reinforces it.
    func testAmbiguousReadsAsAWarningRatherThanANeutralAbsence() {
        let ambiguous = RunnerRowPresentation.chipTone(
            for: .ambiguous(.versionDoesNotIdentify(reported: "x"))
        )
        XCTAssertEqual(describe(ambiguous), "warning")
        XCTAssertEqual(describe(RunnerRowPresentation.chipTone(for: .ready)), "ok")
        XCTAssertEqual(describe(RunnerRowPresentation.chipTone(for: .absent)), "neutral")
        XCTAssertEqual(describe(RunnerRowPresentation.chipTone(for: .presentUnauthed)), "neutral")
    }

    /// `--info` marks provenance only, never run status. A runner's availability is
    /// a status, so no state may map to the info tone.
    func testNoRunnerStateUsesTheProvenanceTone() {
        let states: [RunnerState] = [
            .ready, .presentUnauthed, .absent,
            .ambiguous(.versionProbeFailed("x")),
        ]
        for state in states {
            XCTAssertNotEqual(describe(RunnerRowPresentation.chipTone(for: state)), "info")
        }
    }

    private func describe(_ tone: Chip.Tone) -> String {
        switch tone {
        case .neutral: return "neutral"
        case .ok: return "ok"
        case .warning: return "warning"
        case .error: return "error"
        case .info: return "info"
        }
    }
}

final class SkillInstallRowTests: XCTestCase {
    private func status(_ id: SkillTargetID, _ state: SkillInstallState) -> SkillTargetStatus {
        SkillTargetStatus(id: id, state: state, directory: URL(fileURLWithPath: "/tmp/\(id.rawValue)"))
    }

    /// The mock's own row: two current, one out of date.
    func testTheMocksChipsRenderAsTheMockWritesThem() {
        let statuses = [
            status(.claude, .current), status(.codex, .current), status(.cursor, .outdated),
        ]
        XCTAssertEqual(statuses.map(\.chipTitle), ["Claude ✓", "Codex ✓", "Cursor — out of date"])
        XCTAssertEqual(SkillRowPresentation.actionTitle(for: statuses), "Update")
    }

    func testTheButtonSaysWhatPressingItDoes() {
        XCTAssertEqual(
            SkillRowPresentation.actionTitle(for: [status(.claude, .absent)]), "Install"
        )
        XCTAssertEqual(
            SkillRowPresentation.actionTitle(for: [status(.claude, .outdated)]), "Update"
        )
        XCTAssertEqual(
            SkillRowPresentation.actionTitle(for: [status(.claude, .current)]), "Installed"
        )
    }

    /// Nothing to do is not the same as something to do — the button goes quiet
    /// rather than offering to rewrite three current installs.
    func testThereIsNoWorkWhenEverythingIsCurrentOrLinked() {
        XCTAssertFalse(SkillRowPresentation.hasWorkToDo([
            status(.claude, .linked(destination: URL(fileURLWithPath: "/shared"))),
            status(.codex, .current),
        ]))
        XCTAssertTrue(SkillRowPresentation.hasWorkToDo([status(.cursor, .absent)]))
    }

    /// A `foreign` install is not offered as work, because pressing the button
    /// would have to refuse. It gets a sentence instead.
    func testARefusingStateIsExplainedRatherThanLeftAsAChip() {
        let foreign = [status(.codex, .foreign), status(.claude, .current)]
        XCTAssertFalse(SkillRowPresentation.hasWorkToDo(foreign))
        XCTAssertEqual(
            SkillRowPresentation.footnote(for: foreign),
            "One CLI already has a copy Dossier did not write. It is left as it is until you say otherwise."
        )

        let linked = [status(.claude, .linked(destination: URL(fileURLWithPath: "/shared")))]
        XCTAssertTrue(SkillRowPresentation.footnote(for: linked)?.contains("leaves it alone") == true)

        let broken = [status(.claude, .sourceUnreadable("gone"))]
        XCTAssertTrue(SkillRowPresentation.footnote(for: broken)?.contains("nothing was changed") == true)
    }

    func testNoFootnoteWhenEverythingIsOrdinary() {
        XCTAssertNil(SkillRowPresentation.footnote(for: [
            status(.claude, .current), status(.codex, .outdated), status(.cursor, .absent),
        ]))
    }
}
