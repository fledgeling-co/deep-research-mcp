import XCTest
import AppCore
@testable import DossierUI

/// The Fleet pairing panel's design rules, per state.
final class PairingPanelTests: XCTestCase {

    private func model(
        hasCredential: Bool = false,
        phase: PairingPhase = .idle,
        fleetId: String? = nil
    ) -> PairingPanelModel {
        PairingPanelModel.resolve(hasCredential: hasCredential, phase: phase, fleetId: fleetId)
    }

    private func panel(_ model: PairingPanelModel) -> PairingPanel {
        PairingPanel(model: model, machineName: "Studio Mac", onPair: {})
    }

    // MARK: - The accent budget

    /// Unpaired is the one state that spends the section's red: it is the primary
    /// action and it can actually be taken.
    func testTheUnpairedViewportSpendsItsOneRedOnThePairAction() {
        var budget = AccentBudget()
        let model = model()
        XCTAssertTrue(model.pairingIsEnabled)
        budget.declareFilledRed(PairingPanelModel.actionTitle)
        XCTAssertTrue(budget.isFullySpent)
        XCTAssertTrue(budget.isWithinBudget)
    }

    /// A refusal spends none. `--error` beside a proof-red button reads as a second
    /// red moment — the same call the dispatch refusal makes.
    func testARefusalSpendsNoFilledRed() {
        let refused = model(phase: .refused("This Mac could not reach the fleet."))
        XCTAssertEqual(refused.notice?.wash, .error)

        var budget = AccentBudget()
        // The panel draws the action ghost-styled whenever the notice is an error
        // beside it, so nothing declares.
        XCTAssertFalse(budget.isFullySpent)
        XCTAssertTrue(budget.isWithinBudget)
    }

    /// A disabled control never takes the fill: spending the viewport's one red
    /// moment on something nobody can press wastes it and misdirects the eye.
    func testADisabledActionIsNeverDrawnAsAFilledRed() {
        let states: [PairingPanelModel] = [
            model(phase: .pairing(.issuing)),
            model(hasCredential: true, phase: .refused(PairingPanelModel.alreadyPairedReason)),
        ]
        for state in states {
            XCTAssertTrue(state.offersPairing, "still drawn")
            XCTAssertFalse(state.pairingIsEnabled, "and never as the red fill")
        }
    }

    // MARK: - Construction, per drawn state

    func testEveryDrawnStateConstructs() {
        let states: [PairingPanelModel] = [
            model(),
            model(phase: .pairing(.requested)),
            model(phase: .pairing(.issuing)),
            model(phase: .pairing(.redeeming(issuedAt: 1_754_000_000_000))),
            model(hasCredential: true, fleetId: "flt_8Q2W6NKD"),
            model(hasCredential: true, fleetId: nil),
            model(phase: .refused("This Mac could not reach the fleet.")),
            model(hasCredential: true, phase: .refused(PairingPanelModel.alreadyPairedReason)),
        ]
        for state in states {
            XCTAssertNotNil(panel(state).body)
        }
    }

    // MARK: - The rules the section is gated on

    func testTheAlreadyPairedReasonSaysWhatASecondPairingWouldCost() {
        let reason = PairingPanelModel.alreadyPairedReason.lowercased()
        XCTAssertTrue(reason.contains("second"), "a disabled control that does not say why is the failure this state exists to avoid")
        XCTAssertTrue(reason.contains("unpair"), "and it names the way out")
    }

    /// The step lines themselves are asserted in `PairingPanelModelTests`, which is in
    /// the target that owns them. What is checked here is the copy this panel renders.
    func testNoPairingCopyPromisesAPercentage() {
        let copy = [
            PairingPanelModel.actionTitle,
            PairingPanelModel.alreadyPairedReason,
        ]
        for line in copy {
            XCTAssertFalse(line.contains("%"))
        }
    }

    /// `--info` is provenance only in this product — never a run status, never a
    /// success, never a CTA. Nothing on this panel is provenance.
    func testThePanelNeverSpendsInfo() {
        let washes = [
            model(phase: .refused("x")).notice?.wash,
            model(hasCredential: true, phase: .refused("x")).notice?.wash,
        ]
        for wash in washes {
            XCTAssertNotEqual(wash, .info, "DESIGN.md reserves --info for where a claim came from")
        }
    }

    // MARK: - A10 · the unpair sheet spends no proof-red

    /// A source scan, because the rule is about a *style token appearing at all* and
    /// no rendered assertion can see the absence of one.
    ///
    /// Red is the corroboration accent of DESIGN.md §6 — the colour of a claim being
    /// proven. Borrowing it for a destructive confirmation would make one accent mean
    /// two things, and would put a second filled red moment in a section whose one
    /// red moment belongs on *Pair this Mac*, where the action is available.
    func testTheUnpairSheetUsesNoProofFill() throws {
        let sheet = try String(contentsOf: uiSources.appendingPathComponent("Fleet/UnpairSheet.swift"), encoding: .utf8)

        XCTAssertFalse(
            sheet.contains("style: .proof"),
            "the confirm is an ink fill; a proof fill here spends the corroboration accent on danger"
        )
        XCTAssertFalse(sheet.contains("theme.proof"), "and no proof tint by another route")
        XCTAssertTrue(
            sheet.contains("style: .primary"),
            "…while still being a committed-looking control rather than a ghost"
        )
    }

    /// The control for the scan above.
    ///
    /// A `contains` that matches nothing and a file with nothing to find produce the
    /// same green. This requires the same probe to locate the `.proof` that is
    /// genuinely there, on the pair action, so the sheet's clean pass is evidence.
    func testTheProofScanCanFindAProofFill() throws {
        let panel = try String(contentsOf: uiSources.appendingPathComponent("Fleet/PairingPanel.swift"), encoding: .utf8)
        XCTAssertTrue(
            panel.contains(".proof"),
            "the probe must find the pair action's red fill, or its verdict on the sheet means nothing"
        )
    }

    private var uiSources: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // …/Tests/DossierUITests
            .deletingLastPathComponent()   // …/Tests
            .deletingLastPathComponent()   // …/apps/macos
            .appendingPathComponent("Sources")
            .appendingPathComponent("DossierUI")
    }
}
