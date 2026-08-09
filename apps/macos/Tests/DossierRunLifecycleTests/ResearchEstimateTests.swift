import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The band the composer shows and the band the ledger records are one function.
///
/// Every number below is read from `Credits.tierEstimates` rather than written as
/// `1`, `3` or `7`. A test that restates the constants it is checking passes
/// happily while the two copies drift apart, which is the exact failure the type
/// exists to prevent.
final class ResearchEstimateTests: XCTestCase {

    // MARK: - The table is the source

    func testBothTiersArePresentInTheKitsTableSoTheFallbackIsUnreachable() {
        XCTAssertNotNil(Credits.tierEstimates[.fast])
        XCTAssertNotNil(Credits.tierEstimates[.max])
    }

    func testAMeteredRunnersBandIsTheKitsOwnTierBand() {
        for tier in [RunTier.fast, RunTier.max] {
            let expected = try! XCTUnwrap(Credits.tierEstimates[tier])
            guard case let .range(low, high) = ResearchEstimate.band(tier: tier, billing: .metered) else {
                return XCTFail("a metered runner must carry a band, not `.free`")
            }
            XCTAssertEqual(low, Decimal(expected.lowUsd), "\(tier) low")
            XCTAssertEqual(high, Decimal(expected.highUsd), "\(tier) high")
        }
    }

    func testMaxCostsMoreThanFast() {
        guard case let .range(_, fastHigh) = ResearchEstimate.band(tier: .fast, billing: .metered),
              case let .range(_, maxHigh) = ResearchEstimate.band(tier: .max, billing: .metered)
        else { return XCTFail("both tiers must carry a band") }
        XCTAssertGreaterThan(maxHigh, fastHigh)
    }

    // MARK: - Billing decides whether anything is metered at all

    /// The product's central claim: a signed-in CLI you already pay for costs
    /// nothing extra. Quoting a metered band beside that would contradict the
    /// first-run screen's own promise and overstate the cost by all of it.
    func testASubscriptionRunnerIsFreeAtBothTiers() {
        for tier in [RunTier.fast, RunTier.max] {
            XCTAssertEqual(ResearchEstimate.band(tier: tier, billing: .subscription), .free)
            XCTAssertEqual(ResearchEstimate.band(tier: tier, billing: .subscription).formatted, "$0")
        }
    }

    /// `.unconfirmed` is deliberately not ranked as a subscription in
    /// `BillingModel.beatsMeteredBalance`, and must not be treated as one here:
    /// `$0` would be a promise nobody verified.
    func testAnUnconfirmedRunnerShowsTheBandRatherThanPromisingFree() {
        XCTAssertNotEqual(ResearchEstimate.band(tier: .fast, billing: .unconfirmed), .free)
        XCTAssertEqual(
            ResearchEstimate.band(tier: .fast, billing: .unconfirmed),
            ResearchEstimate.band(tier: .fast, billing: .metered)
        )
    }

    func testEveryCatalogueRunnerResolvesToABandWithoutCrashing() {
        for descriptor in RunnerCatalogue.all {
            for tier in [RunTier.fast, RunTier.max] {
                let band = ResearchEstimate.band(tier: tier, billing: descriptor.billing)
                XCTAssertFalse(band.formatted.isEmpty, "\(descriptor.id) \(tier)")
            }
        }
    }

    // MARK: - Cents, and the direction they round

    func testCentsMatchTheBandAndRoundAwayFromZero() {
        for tier in [RunTier.fast, RunTier.max] {
            let expected = try! XCTUnwrap(Credits.tierEstimates[tier])
            let cents = ResearchEstimate.cents(tier: tier, billing: .metered)
            XCTAssertEqual(cents.low, Money.centsFromUsd(expected.lowUsd))
            XCTAssertEqual(cents.high, Money.centsFromUsd(expected.highUsd))
            XCTAssertLessThanOrEqual(cents.low, cents.high)
        }
    }

    func testASubscriptionRunnerCommitsNothing() {
        let cents = ResearchEstimate.cents(tier: .max, billing: .subscription)
        XCTAssertEqual(cents.low, 0)
        XCTAssertEqual(cents.high, 0)
    }

    // MARK: - Costs are bands, never quotes

    /// Structural, not a matter of care: there is no member on the returned type
    /// that yields a single figure, so a call site cannot harden the band into
    /// one even by accident.
    func testTheBandFormatsAsARangeAndNeverAsOneNumber() {
        let formatted = ResearchEstimate.band(tier: .max, billing: .metered).formatted
        XCTAssertTrue(formatted.hasPrefix("~$"), formatted)
        XCTAssertTrue(formatted.contains("–"), "an en dash, as every mock writes it: \(formatted)")
    }

    // MARK: - The reason travels with the number

    func testTheNoteIsTheRunnersOwnDatedBillingNote() {
        for descriptor in RunnerCatalogue.all {
            XCTAssertEqual(ResearchEstimate.note(for: descriptor), descriptor.billingNote)
            XCTAssertFalse(descriptor.billingNote.isEmpty, "\(descriptor.id) states no reason")
        }
    }

    func testTheDisclaimerIsTheMocksOwnSentence() {
        XCTAssertEqual(
            ResearchEstimate.bandDisclaimer,
            "A band, not a quote. You are charged whether or not you read the result."
        )
    }
}
