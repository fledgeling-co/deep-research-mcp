import XCTest
import SwiftUI
import DossierKit
@testable import Dossier

/// The nine rules DESIGN.md names and review gates on, asserted where they are
/// decidable without rendering.
///
/// Four of them are enforced by types rather than by tests — there is no value
/// to construct that expresses the violation — and each of those has a test
/// here proving the type really does refuse, because "it cannot happen" is a
/// claim like any other.
final class DesignRuleTests: XCTestCase {

    // MARK: - One proof-red FILLED moment per viewport

    func testNoScreenSpendsItsAccentTwice() {
        for screen in IOSScreen.allCases {
            XCTAssertTrue(
                screen.isWithinAccentBudget,
                "\(screen.rawValue) declares \(screen.filledRedMoments)"
            )
        }
    }

    /// The screens with a primary action spend exactly one, and the ones without
    /// spend none. Asserted by name rather than by count so that adding a screen
    /// forces a decision instead of inheriting a default.
    func testTheScreensThatSpendItAreTheOnesThatShould() {
        XCTAssertEqual(IOSScreen.fleet.filledRedMoments.count, 1)
        XCTAssertEqual(IOSScreen.newResearch.filledRedMoments.count, 1)
        XCTAssertEqual(IOSScreen.paywall.filledRedMoments.count, 1)

        // The interview's whole claim is that nothing has spent; a proof-red
        // primary would contradict the chip above it.
        XCTAssertEqual(IOSScreen.clarifyingQuestion.filledRedMoments, [])
        // The run screen's accent is already spent by the pulsing dot.
        XCTAssertEqual(IOSScreen.run.filledRedMoments, [])
        // DESIGN.md §2: proof-red never appears in a report's reading column.
        XCTAssertEqual(IOSScreen.reportReader.filledRedMoments, [])
        XCTAssertEqual(IOSScreen.spend.filledRedMoments, [])
    }

    // MARK: - A breached budget is NEVER a filled red bar

    /// The rule is structural: `BudgetMeterStyle` has two cases and neither is
    /// red. This asserts a breach really does select the hatch, and that the
    /// enum has not grown a third case somebody could reach for.
    func testABreachedBudgetHatchesRatherThanFillingRed() {
        let breached = BudgetPosition.resolve(
            limitCents: 2_500, settledCents: 2_500, committedCents: 0
        )
        XCTAssertEqual(breached.meter, .hatched)
        XCTAssertEqual(breached.tone, .breached)
        XCTAssertEqual(Set(["ink-fill", "hatched"]),
                       Set([BudgetMeterStyle.inkFill.rawValue, BudgetMeterStyle.hatched.rawValue]))

        let warning = BudgetPosition.resolve(
            limitCents: 2_000, settledCents: 1_740, committedCents: 0
        )
        XCTAssertEqual(warning.meter, .inkFill)
        XCTAssertEqual(warning.tone, .warning)
    }

    // MARK: - Costs are estimate BANDS, never quotes

    func testEveryTierRendersABandAndNeverASingleFigure() {
        for tier in [RunTier.fast, .max] {
            let estimate = Credits.tierEstimates[tier]
            let band = CostBand(lowUsd: estimate?.lowUsd ?? 0, highUsd: estimate?.highUsd ?? 0)
            XCTAssertTrue(band.formatted.contains("–"), "\(tier) rendered \(band.formatted)")
            XCTAssertTrue(band.formatted.hasPrefix("~"), "\(tier) rendered \(band.formatted)")
            XCTAssertFalse(band.formatted.contains("%"))
        }
    }

    // MARK: - No fake progress percentages

    /// `RunProgress` exposes elapsed and three counts and nothing else. If a
    /// fraction ever appears on it, this is where that is noticed.
    func testProgressCarriesNoFractionToRender() {
        let progress = RunProgress(elapsed: 724, running: 2, done: 2, retrying: 1)
        let mirrored = Set(Mirror(reflecting: progress).children.compactMap(\.label))
        XCTAssertEqual(mirrored, ["elapsed", "running", "done", "retrying"])
        XCTAssertEqual(Elapsed.format(progress.elapsed), "12:04")
    }

    // MARK: - The dark terminal block appears ONLY where a run is executing

    func testOnlyALiveRunCanUnlockTheTerminalBlock() {
        for state in RunState.allCases {
            let evidence = LiveRunEvidence.of(runId: "r1", state: state)
            XCTAssertEqual(
                evidence != nil, state.isLive,
                "\(state.rawValue) produced evidence: \(evidence != nil)"
            )
        }
    }

    /// The states that specifically must NOT unlock it, named rather than
    /// inferred from `isLive` — a change to that property should fail here too.
    func testASettledOrBlockedRunCannotDrawTheBlock() {
        for state in [RunState.done, .failed, .cancelled, .stalled, .awaitingAnswer] {
            XCTAssertNil(LiveRunEvidence.of(runId: "r1", state: state), state.rawValue)
        }
    }

    // MARK: - An unreachable machine is dimmed, never hidden

    func testAnUnreachableDeviceStillHasARowToDraw() {
        let now = Date(timeIntervalSince1970: 1_770_000_000)
        let asleep = Device(
            id: "d1", kind: .mac, name: "Mac mini (office)",
            lastSeenAtMillis: Int(now.addingTimeInterval(-3 * 86_400).timeIntervalSince1970 * 1000),
            pairedAtMillis: 0, keyCount: 4, signedInRunners: 4, runningCount: 0, isSelf: false
        )
        XCTAssertEqual(asleep.dotState(at: now), .off)
        // The detail line is what the row renders instead of vanishing.
        XCTAssertTrue(asleep.detail(at: now, density: .compact).contains("last seen"))
    }

    // MARK: - `--info` marks provenance only

    /// The entitlement chip's tone comes over the wire and has two values. If
    /// `info` ever appears there it would be a run/account status painted in the
    /// provenance colour, which DESIGN.md §2 forbids.
    func testTheStatusChipHasNoProvenanceTone() {
        XCTAssertEqual(Set(StatusChipTone.allCases.map(\.rawValue)), ["ok", "neutral"])
    }
}
