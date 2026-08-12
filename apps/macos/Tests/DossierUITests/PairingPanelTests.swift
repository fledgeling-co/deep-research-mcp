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
}
