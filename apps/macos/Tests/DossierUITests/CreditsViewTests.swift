import XCTest
import SwiftUI
import AppCore
import DossierKit
@testable import DossierUI

/// The Credits section, against the design rules it is easiest to break.
///
/// Asserted as decisions rather than by rendering, for the reason
/// `RunnerPickerTests` gives: a SwiftUI body is not an oracle. What is checked
/// here is what the section is ALLOWED to draw.
final class CreditsViewTests: XCTestCase {

    private func funded() -> CreditsModel {
        CreditsModel(
            view: DossierKit.CreditsView.of(
                entitled: true,
                unavailableReason: nil,
                ledger: CreditLedger(grantedCents: 5_000, settledCents: 2_520, committedCents: 0)
            )
        )
    }

    private func gated() -> CreditsModel {
        CreditsModel(
            view: DossierKit.CreditsView.of(
                entitled: false,
                unavailableReason: nil,
                ledger: CreditLedger(grantedCents: 0, settledCents: 0, committedCents: 0)
            )
        )
    }

    // MARK: - one proof-red FILLED moment per viewport

    func testTheEntitledSectionSpendsExactlyOneFilledRed() {
        var budget = AccentBudget()
        for _ in 0..<funded().filledAccents { budget.declareFilledRed("+ $100") }
        XCTAssertTrue(budget.isWithinBudget)
        XCTAssertTrue(budget.isFullySpent)
    }

    func testTheGatedSectionSpendsNone() {
        // `See plans` is ink. A viewport whose only red is on an upsell has
        // spent the product's one accent on asking for money.
        var budget = AccentBudget()
        for _ in 0..<gated().filledAccents { budget.declareFilledRed("See plans") }
        XCTAssertTrue(budget.isWithinBudget)
        XCTAssertFalse(budget.isFullySpent)
    }

    func testTheBudgetCheckCanActuallyFail() {
        // The negative control: two declared fills must break the budget, or
        // the check above proves nothing.
        var budget = AccentBudget()
        budget.declareFilledRed("+ $50")
        budget.declareFilledRed("+ $100")
        XCTAssertFalse(budget.isWithinBudget)
    }

    // MARK: - the dark terminal block appears only where a run is executing

    func testThisSectionCannotPaintTheTerminalBlock() {
        // A credit balance is money sitting still. The block, the pulsing dot
        // and an elapsed counter depict a run EXECUTING, and DESIGN.md's own
        // self-critique names the block as the thing most likely to
        // metastasise. The model carries no field any of them could read.
        let mirror = Mirror(reflecting: funded())
        let names = mirror.children.compactMap(\.label).joined(separator: " ")
        XCTAssertFalse(names.contains("terminal"))
        XCTAssertFalse(names.contains("progress"))
        XCTAssertFalse(names.contains("elapsed"))
    }

    // MARK: - no meter, because there is no ceiling

    func testTheSectionDescribesNoMeter() {
        // A credit balance has no limit and no period, so a meter would be
        // drawing a denominator that does not exist. `BudgetMeter` takes a
        // `MeterStyle`, and nothing in this model can produce one.
        guard case let .entitled(view) = funded() else { return XCTFail("expected entitled") }
        let mirror = Mirror(reflecting: view)
        for child in mirror.children {
            XCTAssertFalse(child.value is MeterStyle, child.label ?? "")
        }
    }

    // MARK: - costs before spend are bands; money already moved is exact

    func testTheBalanceIsExactAndWhatItBuysIsABand() {
        guard case let .entitled(view) = funded() else { return XCTFail("expected entitled") }
        XCTAssertEqual(view.balance, "$24.80")
        XCTAssertTrue(view.runsEstimate.hasPrefix("≈"))
        XCTAssertTrue(view.runsEstimate.contains("–"))
    }

    // MARK: - the section is drawable in both states without a fetch

    func testAnUnloadedSectionDrawsNeitherCard() {
        // The shell's own empty state stands until the entitlement is read.
        XCTAssertFalse(CreditsModel.unloaded.hasLoaded)
    }
}
