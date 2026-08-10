import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The two states that reach the refusal card, and the design rules the card is
/// the easiest place in the product to break.
final class RefusalCardModelTests: XCTestCase {

    private var refusal: RunRefusal {
        RunRefusal(
            headline: "This run would exceed the OpenAI budget",
            detail: "Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.",
            providerId: "openai",
            providerLabel: "OpenAI",
            resetLabel: "1 Sep"
        )
    }

    // MARK: - A5

    func testARefusedRunAndAPreflightRefusalSayWhichTheyAre() {
        XCTAssertEqual(
            RefusalCardModel(moment: .refused, refusal: refusal).chipTitle,
            "✕ Refused"
        )
        XCTAssertEqual(
            RefusalCardModel(moment: .wouldBeRefused, refusal: refusal).chipTitle,
            "✕ Would be refused"
        )
    }

    /// The mock's three positions, with the middle one saying what a Mac can
    /// actually do. `StartRequestFactory` creates one member per run, so *Run
    /// without OpenAI* names nothing available.
    func testTheThreeWaysOutAreTheMocksThreePositions() {
        let ways = RefusalCardModel(moment: .refused, refusal: refusal).waysOut

        XCTAssertEqual(ways.map(\.title), [
            "Raise the limit",
            "Choose a different runner",
            "Wait until 1 Sep",
        ])
        XCTAssertEqual(ways.filter(\.isTertiary).map(\.title), ["Wait until 1 Sep"])
    }

    /// A date nobody computed is not a way out. `SpendLedger` leaves
    /// `periodResetLabel` empty when the window could not be named, and offering
    /// *Wait until* against nothing would be inventing a date.
    func testWithNoResetLabelTheThirdWayOutIsNotOffered() {
        var withoutReset = refusal
        withoutReset.resetLabel = ""

        let ways = RefusalCardModel(moment: .refused, refusal: withoutReset).waysOut
        XCTAssertEqual(ways.map(\.title), ["Raise the limit", "Choose a different runner"])
    }

    func testRaiseTheLimitCarriesTheProviderItWouldOpen() {
        let model = RefusalCardModel(moment: .refused, refusal: refusal)
        XCTAssertEqual(model.raiseLimitProvider, "openai")

        guard case let .raiseLimit(providerId, providerLabel) = model.waysOut[0] else {
            return XCTFail("the first way out names the provider")
        }
        XCTAssertEqual(providerId, "openai")
        XCTAssertEqual(providerLabel, "OpenAI")
    }

    // MARK: - A11

    /// **Zero filled proof-red.** An `--error` wash and a filled `--proof` in one
    /// frame ask the reader to rank two reds, and the one that matters loses.
    /// `KeysBudgetsModel` spends none for the same reason.
    func testTheRefusalCardSpendsNoFilledRed() {
        let budget = RefusalCardModel(moment: .refused, refusal: refusal).accentBudget
        XCTAssertEqual(budget.filledRedMoments, [])
        XCTAssertTrue(budget.isWithinBudget)
    }

    /// The card quotes a band and never a number of its own. The only money in it
    /// is inside `detail`, which `BudgetGuard` built from both ends through
    /// `Money.format`.
    func testTheDetailIsABandAndTheCardAddsNoFigureOfItsOwn() {
        let model = RefusalCardModel(moment: .refused, refusal: refusal)
        XCTAssertTrue(model.detail.contains("–"), "an estimate is a band, never a quote")
        XCTAssertEqual(model.detail, refusal.detail, "the sentence travels verbatim")
    }

    func testTheWholeStatementReadsAsOneThingToAScreenReader() {
        let label = RefusalCardModel(moment: .refused, refusal: refusal).accessibilityLabel
        XCTAssertTrue(label.hasPrefix("✕ Refused."))
        XCTAssertTrue(label.contains("Nothing has been charged."))
    }
}

/// The composer's half: a refusal said before the press, and Start disabled with
/// the reason rather than greyed for a cause nobody states.
final class ComposerRefusalTests: XCTestCase {

    private func snapshot(runnerId: String) -> StatusSnapshot {
        StatusSnapshot(
            machine: StatusSnapshot.Machine(id: "m", name: "Studio Mac", keyed: true),
            runners: [StatusSnapshot.RunnerOption(
                id: runnerId, label: "Vercel AI SDK", modelLine: "your Vercel key",
                selectable: true, chipTitle: "Key set", detail: "", tone: .ok
            )]
        )
    }

    private func standings(limitCents: Cents, spent: Cents) -> [ProviderStanding] {
        [ProviderStanding(
            provider: .vercel,
            budget: BudgetLimit(provider: .vercel, limitCents: limitCents),
            settledCents: spent,
            periodResetLabel: "1 Sep"
        )]
    }

    private func model(limitCents: Cents, spent: Cents) -> ComposerModel {
        ComposerModel(
            snapshot: snapshot(runnerId: RunnerID.vercelAISDK.rawValue),
            question: "What do vector database vendors claim about memory?",
            runnerId: RunnerID.vercelAISDK.rawValue,
            tier: .fast,
            standings: standings(limitCents: limitCents, spent: spent)
        )
    }

    // MARK: - A6

    func testAPressThatWouldBeRefusedIsRefusedBeforeItIsPressed() throws {
        let composer = model(limitCents: 100, spent: 0)

        let refusal = try XCTUnwrap(composer.spendRefusal)
        XCTAssertEqual(refusal.providerId, "vercel")
        XCTAssertEqual(refusal.headline, "This run would exceed the Vercel AI Gateway budget")
        XCTAssertEqual(refusal.resetLabel, "1 Sep")

        XCTAssertFalse(composer.canStart)
        XCTAssertEqual(composer.startBlockedReason, refusal.headline)
        XCTAssertNil(composer.payload, "a refused press writes no intent")
    }

    func testAPressTheCeilingCoversIsNotRefused() {
        let composer = model(limitCents: 5000, spent: 0)

        XCTAssertNil(composer.spendRefusal)
        XCTAssertNil(composer.refusalCard)
        XCTAssertTrue(composer.canStart)
    }

    /// With no ceiling supplied nothing is refused — the arrangement
    /// `RunHost.budgetLimits` has, applied to the surface that reads it.
    func testWithNoStandingsNothingIsRefused() {
        let composer = ComposerModel(
            snapshot: snapshot(runnerId: RunnerID.vercelAISDK.rawValue),
            question: "anything",
            runnerId: RunnerID.vercelAISDK.rawValue
        )
        XCTAssertNil(composer.spendRefusal)
        XCTAssertTrue(composer.canStart)
    }

    /// A subscription CLI spends no provider key, so a budget cannot refuse it —
    /// and a card claiming otherwise would be a number about a different pocket,
    /// which is the defect `budgetRemaining`'s own note records.
    func testASubscriptionRunnerIsNeverRefusedForACeiling() {
        let composer = ComposerModel(
            snapshot: snapshot(runnerId: RunnerID.claudeOpus.rawValue),
            question: "anything",
            runnerId: RunnerID.claudeOpus.rawValue,
            standings: standings(limitCents: 1, spent: 1)
        )
        XCTAssertNil(composer.spendRefusal)
    }

    /// The ladder's order. Somebody with no engine signed in is told that first;
    /// a ceiling on a machine that can run nothing answers a question they had
    /// not reached.
    func testTheRunnerReasonBeatsTheBudgetReason() {
        let composer = ComposerModel(
            snapshot: StatusSnapshot(runners: []),
            question: "anything",
            standings: standings(limitCents: 1, spent: 1)
        )
        XCTAssertEqual(
            composer.startBlockedReason,
            "This Mac has not checked which engines are installed yet."
        )
    }

    /// The card the composer draws says it is a forecast, not a verdict.
    func testTheComposersCardSaysItWouldBeRefusedRatherThanWas() throws {
        let card = try XCTUnwrap(model(limitCents: 100, spent: 0).refusalCard)
        XCTAssertEqual(card.moment, .wouldBeRefused)
        XCTAssertEqual(card.chipTitle, "✕ Would be refused")
    }
}
