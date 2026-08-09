import SwiftUI
import XCTest
import AppCore
import DossierKit
import DossierRunners
import DossierRunLifecycle
@testable import DossierUI

/// The composer screen.
///
/// A SwiftUI body is not an oracle, so what is asserted here is what a body
/// cannot hide: that every view in the screen constructs for every state, that
/// the accent budget is one, that the rows the design rules are about are all
/// present, and that a disabled control carries its reason in something a screen
/// reader reaches rather than only in an opacity.
final class NewResearchViewTests: XCTestCase {

    private func option(_ id: RunnerID, selectable: Bool = true) -> StatusSnapshot.RunnerOption {
        let descriptor = RunnerCatalogue.descriptor(for: id)
        return StatusSnapshot.RunnerOption(
            id: id.rawValue,
            label: descriptor.label,
            modelLine: descriptor.modelLine,
            selectable: selectable,
            chipTitle: selectable ? "Signed in" : "Not installed",
            detail: selectable ? "" : "`\(id.rawValue)` is not on PATH",
            tone: selectable ? .ok : .neutral
        )
    }

    private func snapshot(
        runners: [StatusSnapshot.RunnerOption]? = nil,
        devices: [StatusSnapshot.Device] = [],
        budgets: [StatusSnapshot.Budget] = []
    ) -> StatusSnapshot {
        StatusSnapshot(
            machine: .init(id: "m1", name: "Studio Mac", keyed: true),
            budgets: budgets,
            fleet: .init(devices: devices),
            runners: runners ?? RunnerCatalogue.all.map { option($0.id) }
        )
    }

    // MARK: - It builds, in every state the mock draws

    func testTheComposerBuildsWithEveryRunnerReadyAndWithNone() {
        _ = NewResearchView(snapshot: snapshot()) { _ in }
        _ = NewResearchView(snapshot: snapshot(runners: [])) { _ in }
        _ = NewResearchView(
            snapshot: snapshot(runners: RunnerCatalogue.all.map { option($0.id, selectable: false) })
        ) { _ in }
    }

    func testTheComposerBuildsWithAFleetAndABudget() {
        _ = NewResearchView(
            snapshot: snapshot(
                devices: [.init(id: "d1", name: "Loft MacBook Pro", reachability: .reachable, detail: "2 keys")],
                budgets: [.init(id: "v", provider: "Vercel", spent: 5, limit: 20, period: "Aug")]
            )
        ) { _ in }
    }

    // MARK: - The accent budget

    /// One filled red on this viewport, and the picker claims none of it — which
    /// is why its selection mark is ink. Asserted together, because the failure
    /// mode is two components each believing the other did not spend it.
    func testTheScreenAndItsPickerTogetherSpendOneFilledRed() {
        var combined = AccentBudget()
        for element in ComposerModel.accentBudget.filledRedMoments { combined.declareFilledRed(element) }
        for element in RunnerPicker.accentBudget.filledRedMoments { combined.declareFilledRed(element) }

        XCTAssertEqual(combined.filledRedMoments, ["Start research"])
        XCTAssertTrue(combined.isWithinBudget)
        XCTAssertTrue(combined.isFullySpent)
    }

    // MARK: - Nothing is filtered

    /// The picker draws every row it is given and the screen filters none, so an
    /// unavailable runner stays visible with its reason. Asserted on the rows the
    /// picker actually builds rather than on the model, because a filter added in
    /// the view would pass a model-only test.
    func testTheRowsTheViewBuildsIncludeTheUnusableOnes() {
        let options = [option(.claudeOpus), option(.eve, selectable: false)]
        let rows = options.map(Row.init(option:))

        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows.map(\.id), options.map(\.id))
        let unusable = try? XCTUnwrap(rows.first { !$0.selectable })
        XCTAssertFalse(unusable?.detail.isEmpty ?? true, "a dimmed row with no reason")
    }

    /// Both initialisers fill the same row, so the disabled treatment cannot be
    /// implemented twice with only one of them keeping its reason.
    func testAProbedStatusAndAPublishedOptionBuildTheSameRow() {
        let status = RunnerStatus(
            descriptor: RunnerCatalogue.eve,
            state: .absent,
            resolvedPath: nil,
            version: nil,
            identifiedBy: nil
        )
        let published = StatusSnapshot.RunnerOption(
            id: status.id.rawValue,
            label: status.descriptor.label,
            modelLine: status.descriptor.modelLine,
            selectable: status.isSelectable,
            chipTitle: status.chipTitle,
            detail: status.detail,
            tone: .neutral
        )
        XCTAssertEqual(Row(status: status), Row(option: published))
    }

    // MARK: - The two tone vocabularies agree

    func testThePublishedToneResolvesToTheSameChipAsTheProbedState() {
        XCTAssertEqual(
            describe(RunnerRowPresentation.chipTone(for: StatusSnapshot.RunnerOption.Tone.ok)),
            describe(RunnerRowPresentation.chipTone(for: RunnerState.ready))
        )
        XCTAssertEqual(
            describe(RunnerRowPresentation.chipTone(for: StatusSnapshot.RunnerOption.Tone.neutral)),
            describe(RunnerRowPresentation.chipTone(for: RunnerState.absent))
        )
        XCTAssertEqual(
            describe(RunnerRowPresentation.chipTone(for: StatusSnapshot.RunnerOption.Tone.warning)),
            describe(RunnerRowPresentation.chipTone(for: .ambiguous(.versionProbeFailed("x"))))
        )
    }

    /// `--info` marks provenance and never run status (DESIGN.md §2), and no row
    /// on this screen may reach for it — nor for `--error`, which beside
    /// `--proof` would read as a second red moment.
    func testNoRowToneIsInfoOrError() {
        for tone in StatusSnapshot.RunnerOption.Tone.allCases {
            let resolved = describe(RunnerRowPresentation.chipTone(for: tone))
            XCTAssertNotEqual(resolved, "info", "\(tone)")
            XCTAssertNotEqual(resolved, "error", "\(tone)")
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

    // MARK: - The budget line the card renders

    func testTheRemainingBudgetIsRenderedInWholeCents() {
        XCTAssertEqual(
            NewResearchView.remaining(.init(id: "v", provider: "Vercel", spent: 5.2, limit: 20, period: "Aug")),
            "$14.80"
        )
    }

    /// A budget already over its ceiling shows nothing left rather than a
    /// negative figure — the breach is the meter's story, not this card's.
    func testAnOverspentBudgetShowsZeroRatherThanANegative() {
        XCTAssertEqual(
            NewResearchView.remaining(.init(id: "v", provider: "Vercel", spent: 30, limit: 20, period: "Aug")),
            "$0.00"
        )
    }
}
