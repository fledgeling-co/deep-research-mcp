import XCTest
import DossierKit
@testable import AppCore

/// The Credits section's decisions, asserted directly.
///
/// The rule this section exists to protect — **a non-subscriber is told why,
/// and is never shown a dead control** — is checked against the model rather
/// than against a rendered view, because a view can contain the right words for
/// the wrong reason and keeps passing once somebody deletes the element that
/// carried them.
final class CreditsModelTests: XCTestCase {

    private func funded(_ granted: Cents = 5_000, settled: Cents = 2_520) -> CreditsModel {
        CreditsModel(
            view: CreditsView.of(
                entitled: true,
                unavailableReason: nil,
                ledger: CreditLedger(grantedCents: granted, settledCents: settled, committedCents: 0)
            )
        )
    }

    private func gated(_ reason: String? = nil) -> CreditsModel {
        CreditsModel(
            view: CreditsView.of(
                entitled: false,
                unavailableReason: reason,
                ledger: CreditLedger(grantedCents: 0, settledCents: 0, committedCents: 0)
            )
        )
    }

    // MARK: - The gate

    func testAGatedSectionCarriesAReasonAndNoBalance() {
        guard case let .notSubscribed(view) = gated() else {
            return XCTFail("expected the gated case")
        }
        XCTAssertEqual(view.reason, CreditsText.gateReason)
        XCTAssertEqual(view.action, "See plans")
        // The whole of "not just a disabled control": this case has no balance
        // field and no top-up field for a view to render greyed out.
        XCTAssertEqual(view.plans.map(\.price), ["$12 / mo", "$13.80 / mo"])
    }

    func testAGatedSectionAlwaysHasSomethingToRead() {
        for reason in [nil, "", "   "] as [String?] {
            XCTAssertFalse(gated(reason).hasUnexplainedGate, reason ?? "nil")
        }
        XCTAssertFalse(funded().hasUnexplainedGate)
    }

    func testTheGateCheckCanActuallyFail() {
        // The negative control. A checker that cannot report the defect it
        // exists to find is not a check — a lesson this repo has paid for once.
        let blank = CreditsModel.notSubscribed(
            .init(reason: "   ", plans: [], appleNote: "", action: "See plans")
        )
        XCTAssertTrue(blank.hasUnexplainedGate)
    }

    func testAGatedSectionCarriesTheEntitlementsOwnReasonWhenItHasOne() {
        guard case let .notSubscribed(view) = gated("Your subscription lapsed on 3 August.") else {
            return XCTFail("expected the gated case")
        }
        XCTAssertEqual(view.reason, "Your subscription lapsed on 3 August.")
    }

    // MARK: - The balance

    func testAnEntitledSectionCarriesAnExactBalanceAndABandBesideIt() {
        guard case let .entitled(view) = funded() else {
            return XCTFail("expected the entitled case")
        }
        XCTAssertEqual(view.balance, "$24.80")
        XCTAssertEqual(view.runsEstimate, "≈ 8–24 fast runs, or 3–8 max runs")
        // One is a fact and the other is a forecast, and they are set
        // differently on purpose.
        XCTAssertFalse(view.balance.contains("≈"))
        XCTAssertTrue(view.runsEstimate.hasPrefix("≈"))
    }

    func testTheSpendRuleAndTheTermsAreStatedOnTheCard() {
        guard case let .entitled(view) = funded() else {
            return XCTFail("expected the entitled case")
        }
        XCTAssertEqual(view.spendRule, CreditsText.spendRule)
        XCTAssertEqual(view.termsNote, CreditsText.termsNote)
        XCTAssertTrue(view.termsNote.contains("do not expire"))
    }

    func testABalanceTooSmallForARunSaysSoRatherThanShowingAZeroBand() {
        guard case let .entitled(view) = funded(2_500, settled: 2_450) else {
            return XCTFail("expected the entitled case")
        }
        XCTAssertEqual(view.balance, "$0.50")
        XCTAssertEqual(view.runsEstimate, CreditsText.notEnoughForARun)
    }

    // MARK: - The accent budget

    func testThisViewportSpendsExactlyOneFilledRed() {
        XCTAssertEqual(funded().filledAccents, 1)
    }

    func testTheGatedCardSpendsNoAccentAtAll() {
        // `See plans` is ink. The accent is not for an upsell.
        XCTAssertEqual(gated().filledAccents, 0)
    }

    // MARK: - Unloaded

    func testUnloadedIsNotTheSameAsUnsubscribed() {
        // Telling somebody their plan does not include credits, when the truth
        // is that we have not asked yet, is a claim we have no basis for.
        XCTAssertFalse(CreditsModel.unloaded.hasLoaded)
        XCTAssertFalse(CreditsModel.unloaded.hasUnexplainedGate)
        XCTAssertEqual(CreditsModel.unloaded.filledAccents, 0)
        XCTAssertTrue(gated().hasLoaded)
        XCTAssertTrue(funded().hasLoaded)
    }

    // MARK: - The shell's own contract

    func testTheSectionRecordsIntentsRatherThanExecuting() {
        // Controls record intents; nothing in this shell reaches a payment
        // provider, which is what makes it impossible for a wedged UI to charge
        // anybody.
        XCTAssertTrue(Intent.Kind.allCases.contains(.startTopUp))
        XCTAssertTrue(Intent.Kind.allCases.contains(.seePlans))
    }

    func testTheCreditsSectionIsReachableFromFirstLaunch() {
        XCTAssertTrue(SectionCatalog.all.contains(.credits))
        XCTAssertEqual(ShellSection.credits.title, "Credits")
    }
}
