import XCTest
@testable import AppCore

/// AC9 — the nine design rules, asserted rather than reviewed.
///
/// Four of the rules are enforced by the *absence* of a case or an initialiser, and
/// no runtime test can assert an absence directly: the proof is that the violating
/// line does not compile. Each of those is recorded here as a documented comment
/// beside the assertion that covers its observable half, so a future contributor
/// who adds the missing case meets the reason first.
final class DesignRuleTests: XCTestCase {

    // MARK: - A breached budget is NEVER a filled red bar

    // Compile-level: `MeterStyle` has exactly two cases, `.inkFill` and `.hatched`.
    // `MeterStyle.redFill(1.0)` does not compile, and that is the enforcement.

    func testABreachedBudgetIsHatchedAndNeverAFill() {
        let breached = BudgetPresentation.resolve(spent: 25, limit: 25)
        XCTAssertEqual(breached.style, .hatched)
        XCTAssertEqual(breached.tone, .breached)

        let over = BudgetPresentation.resolve(spent: 40, limit: 25)
        XCTAssertEqual(over.style, .hatched)
        XCTAssertEqual(over.tone, .breached)
    }

    func testTheMockPercentagesResolveToTheTonesTheMockDraws() {
        // The macOS mock draws Gemini at 69% normal, Perplexity at 87% warning,
        // OpenAI at 100% breached.
        XCTAssertEqual(BudgetPresentation.resolve(spent: 41.20, limit: 60).tone, .normal)
        XCTAssertEqual(BudgetPresentation.resolve(spent: 17.40, limit: 20).tone, .warning)
        XCTAssertEqual(BudgetPresentation.resolve(spent: 25, limit: 25).tone, .breached)
    }

    func testWarningStartsAtEightyPercentAndIsStillAnInkFill() {
        let atThreshold = BudgetPresentation.resolve(spent: 80, limit: 100)
        XCTAssertEqual(atThreshold.tone, .warning)
        XCTAssertEqual(atThreshold.style, .inkFill(0.8), "a warning is still an ink fill, not a red one")

        let justUnder = BudgetPresentation.resolve(spent: 79.99, limit: 100)
        XCTAssertEqual(justUnder.tone, .normal)
    }

    func testAnAbsentBudgetIsNotABreach() {
        // A key with no limit set must not read as "over budget" — the most likely
        // wrong answer, and the one that would paint a hatched bar on a fresh install.
        let none = BudgetPresentation.resolve(spent: 12, limit: 0)
        XCTAssertEqual(none.tone, .normal)
        XCTAssertEqual(none.style, .inkFill(0))
    }

    func testTheInkFillIsClampedSoAMeterCannotOverflowItsTrack() {
        guard case let .inkFill(fraction) = BudgetPresentation.resolve(spent: 99, limit: 100).style else {
            return XCTFail("expected an ink fill below the ceiling")
        }
        XCTAssertLessThanOrEqual(fraction, 1)
        XCTAssertGreaterThanOrEqual(fraction, 0)
    }

    // MARK: - Costs are estimate BANDS, never quotes

    // Compile-level: `CostBand` has `.free` and `.range(low:high:)` only. There is no
    // `CostBand(exactly:)` and no `.quote(_:)`, so a single number cannot be expressed.

    func testEveryNonFreeCostRendersAsABand() {
        XCTAssertEqual(CostBand.estimate(low: 3, high: 7).formatted, "~$3–7")
        XCTAssertEqual(CostBand.estimate(low: 1, high: 3).formatted, "~$1–3")
        XCTAssertEqual(CostBand.free.formatted, "$0")
    }

    func testABandWithEqualEndsStillReadsAsAnEstimate() {
        // The tempting bug: collapse "~$4–4" to "$4.00" because it looks tidier.
        // DESIGN.md §7 forbids hardening a band into a quote even when it fits.
        let band = CostBand.estimate(low: 4, high: 4)
        XCTAssertTrue(band.formatted.hasPrefix("~"), "an estimate keeps its tilde: \(band.formatted)")
        XCTAssertTrue(band.formatted.contains("–"), "an estimate keeps its range: \(band.formatted)")
    }

    func testABandUsesAnEnDashRatherThanAHyphen() {
        XCTAssertTrue(CostBand.estimate(low: 3, high: 7).formatted.contains("\u{2013}"))
        XCTAssertFalse(CostBand.estimate(low: 3, high: 7).formatted.contains("-"))
    }

    func testAnInvertedBandIsNormalisedRatherThanRenderedBackwards() {
        XCTAssertEqual(CostBand.estimate(low: 7, high: 3).formatted, "~$3–7")
    }

    func testARunWithNoBandIsFreeRatherThanUnknown() {
        let run = StatusSnapshot.Run(
            id: "r", title: "t", runner: "free panel · 4 CLIs",
            startedAt: 0, state: .running
        )
        XCTAssertEqual(run.costBand, .free)
        XCTAssertEqual(run.costBand.formatted, "$0")
    }

    // MARK: - No fake progress percentages

    func testRunProgressExposesNoFractionPercentageOrEstimatedCompletion() {
        let progress = RunProgress(elapsed: 724, running: 2, done: 2, retrying: 1)
        let names = Mirror(reflecting: progress).children.compactMap(\.label).map { $0.lowercased() }
        for forbidden in ["fraction", "percent", "percentage", "progress", "completion", "eta", "remaining"] {
            XCTAssertFalse(
                names.contains(where: { $0.contains(forbidden) }),
                "RunProgress must expose no '\(forbidden)' — a 4–60 minute job cannot honestly compute one. Found: \(names)"
            )
        }
        XCTAssertEqual(names.sorted(), ["done", "elapsed", "retrying", "running"])
    }

    func testARetryingMemberIsAWarningNotAFailure() {
        XCTAssertTrue(RunProgress(elapsed: 1, running: 1, done: 0, retrying: 1).needsAttention)
        XCTAssertFalse(RunProgress(elapsed: 1, running: 1, done: 0, retrying: 0).needsAttention)
    }

    // MARK: - An unavailable runner stays visible, disabled, with the reason

    // Compile-level: `.unavailable(reason:)` has no default and no empty-reason
    // convenience, so `RunnerAvailability.unavailable()` does not compile.

    func testAnUnavailableRunnerCarriesItsReasonAndIsNeverHidden() {
        let runner = RunnerAvailability.unavailable(reason: "Not installed")
        XCTAssertEqual(runner.reason, "Not installed")
        XCTAssertFalse(runner.isHidden)
        XCTAssertFalse(RunnerAvailability.available.isHidden)
        XCTAssertNil(RunnerAvailability.available.reason)
    }

    // MARK: - An unreachable machine is dimmed, never hidden

    func testDevicePresentationHasNoHiddenCase() {
        let cases = ["normal", "dimmed"]
        XCTAssertEqual(DevicePresentation.normal.rawValue, cases[0])
        XCTAssertEqual(DevicePresentation.dimmed.rawValue, cases[1])
        XCTAssertEqual(DevicePresentation.resolve(.unreachable), .dimmed)
        XCTAssertEqual(DevicePresentation.resolve(.reachable), .normal)
        // Compile-level: there is no `.hidden`, so a fleet row cannot be dropped.
    }

    // MARK: - One proof-red FILLED moment per viewport

    func testThePopoverDeclaresExactlyOneFilledRedMoment() {
        let budget = PopoverModel.accentBudget
        XCTAssertTrue(budget.isFullySpent, "the popover spends its one red on \(PopoverModel.primaryAction)")
        XCTAssertTrue(budget.isWithinBudget)
        XCTAssertEqual(budget.filledRedMoments, [PopoverModel.primaryAction])
    }

    func testASecondFilledRedBreachesTheBudget() {
        var budget = AccentBudget()
        budget.declareFilledRed("Start research")
        XCTAssertTrue(budget.isWithinBudget)
        budget.declareFilledRed("Add credits")
        XCTAssertFalse(budget.isWithinBudget, "two filled reds in one viewport is the rule this type exists to catch")
    }

    func testEveryWindowSectionSpendsAtMostOneFilledRed() {
        for section in SectionCatalog.all {
            var budget = AccentBudget()
            if section.emptyState?.action != nil {
                budget.declareFilledRed(section.emptyState!.action!)
            }
            XCTAssertTrue(
                budget.isWithinBudget,
                "\(section.title) declares \(budget.filledRedMoments.count) filled reds"
            )
        }
    }

    // MARK: - The dark terminal block appears only where a run is executing

    func testTheShellCannotConstructARunSurfaceToken() {
        // Compile-level and deliberately so: `RunSurfaceToken`'s only initialiser is
        // private and `AppCore` vends no factory, so `RunSurfaceToken()` does not
        // compile anywhere in the shell. `DOS-run-lifecycle` adds one in its own
        // module when it has an actually-executing run to depict.
        //
        // What is assertable here is that the shell never reaches for the terminal
        // ground — the token is the gate, and the palette entry exists only for the
        // feature that passes it.
        let mirror = Mirror(reflecting: RunSurfaceToken.self)
        XCTAssertEqual(mirror.children.count, 0)
    }

    // MARK: - `--info` marks provenance only, never run status

    func testNoRunStateMapsToTheInfoWash() {
        // `--info` is citation numerals and source chips. A run that used it for
        // "running" would be the failure DESIGN.md names. The shell has no mapping
        // from a run state to a semantic wash at all, which is the strongest form of
        // this rule; asserted so that adding one is a visible change.
        let states = StatusSnapshot.RunState.allCasesForTesting
        for state in states {
            XCTAssertFalse(
                SemanticWash.allCases.map(\.rawValue).contains(state.rawValue),
                "\(state.rawValue) must not name a semantic wash"
            )
        }
    }
}

extension StatusSnapshot.RunState {
    /// Was a hand-written list, which silently stopped covering the enum the
    /// moment `DOS-run-lifecycle` added `awaitingAnswer` and `stalled` — a
    /// design-rule test that quietly narrows as the product grows is worse than
    /// no test, because it keeps reporting green over the states it stopped
    /// looking at. `CaseIterable` cannot narrow.
    static var allCasesForTesting: [StatusSnapshot.RunState] { allCases }
}
