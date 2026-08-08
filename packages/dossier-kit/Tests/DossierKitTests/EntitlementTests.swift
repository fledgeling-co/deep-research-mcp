import XCTest
@testable import DossierKit

/// The Swift entitlement must be the TypeScript entitlement.
///
/// It matters more here than anywhere else in this package. A ledger that drifts
/// renders a wrong number; a paywall that drifts takes money for something the
/// user already owns, or refuses cloud runs to someone who paid for them. Both
/// sides read `packages/contract/src/entitlement.fixtures.json`, so editing
/// either implementation alone fails the other's suite.
final class EntitlementParityTests: XCTestCase {

    // MARK: - The shared fixture table

    private struct Fixtures: Decodable {
        struct Plan: Decodable {
            let id: PlanId
            let label: String
            let months: Int
            let webCents: Int
            let appStoreCents: Int
            let webPrice: String
            let appStorePrice: String
            let noteOnWeb: String
            let noteOnAppStore: String
            let upliftBasisPoints: Int
        }
        struct StatusCase: Decodable {
            let name: String
            let record: EntitlementRecord
            let now: Int
            let status: EntitlementStatus
            let entitled: Bool
        }
        struct Winner: Decodable {
            let source: EntitlementSource
            let planId: PlanId
            let until: Int
            let status: EntitlementStatus
        }
        struct ReconciliationCase: Decodable {
            let name: String
            let recordKeys: [String]
            let now: Int
            let winner: Winner?
            let alsoActive: Int
            let cloudAvailable: Bool
            let cloudReason: String?
        }
        struct OfferCase: Decodable {
            let name: String
            let recordKeys: [String]
            let platform: BillingPlatform
            let kind: String
            let planCount: Int
            let firstPrice: String?
            let note: String?
            let manageAt: ManageTarget?
        }
        struct ChipCase: Decodable {
            let name: String
            let recordKeys: [String]
            let text: String
            let tone: StatusChipTone
        }
        let now: Int
        let plans: [Plan]
        let statuses: [StatusCase]
        let reconciliations: [ReconciliationCase]
        let namedRecords: [String: EntitlementRecord]
        let offers: [OfferCase]
        let chips: [ChipCase]
    }

    /// Located from `#filePath`, exactly as `LedgerTests` does: the file belongs
    /// to `packages/contract` and copying it here would create the second copy
    /// this whole approach exists to prevent.
    private static func loadFixtures() throws -> Fixtures {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/DossierKitTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/packages/dossier-kit
            .deletingLastPathComponent()  // …/packages
            .deletingLastPathComponent()  // repo root
        let data = try Data(
            contentsOf: repoRoot.appendingPathComponent(
                "packages/contract/src/entitlement.fixtures.json")
        )
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    private static func records(_ keys: [String], from fixtures: Fixtures) throws
        -> [EntitlementRecord]
    {
        try keys.map { key in
            guard let record = fixtures.namedRecords[key] else {
                throw XCTSkip("fixture has no record named \(key)")
            }
            return record
        }
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately: if the file cannot be read every parity test
        // below throws, and the failure reads as a dozen broken rules rather
        // than one missing path.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.plans.isEmpty)
        XCTAssertFalse(fixtures.statuses.isEmpty)
        XCTAssertFalse(fixtures.reconciliations.isEmpty)
    }

    // MARK: - The catalogue

    func testPlanPricesMatchTheContract() throws {
        let fixtures = try Self.loadFixtures()
        XCTAssertEqual(fixtures.plans.count, PlanCatalogue.all.count)
        for row in fixtures.plans {
            let plan = PlanCatalogue.descriptor(row.id)
            XCTAssertEqual(plan.label, row.label, row.id.rawValue)
            XCTAssertEqual(plan.months, row.months, row.id.rawValue)
            XCTAssertEqual(plan.webCents, row.webCents, row.id.rawValue)
            XCTAssertEqual(plan.appStoreCents, row.appStoreCents, row.id.rawValue)
            XCTAssertEqual(PlanCatalogue.formatPrice(row.id, .web), row.webPrice)
            XCTAssertEqual(PlanCatalogue.formatPrice(row.id, .appStore), row.appStorePrice)
            XCTAssertEqual(PlanCatalogue.crossPlatformNote(row.id, .web), row.noteOnWeb)
            XCTAssertEqual(PlanCatalogue.crossPlatformNote(row.id, .appStore), row.noteOnAppStore)
            XCTAssertEqual(
                Int((PlanCatalogue.appStoreUplift(row.id) * 10_000).rounded()),
                row.upliftBasisPoints,
                row.id.rawValue
            )
        }
    }

    /// Not an equality against +15%: the mock's quarterly is $37.90, which is
    /// 14.85%, and App Store price points are a rounded ladder. The band catches
    /// what would genuinely be a bug — a price that fails to cover Apple's cut,
    /// or one inflated well past it.
    func testEveryAppStorePriceIsUpliftedAndNeverBelowTheWebPrice() {
        for plan in PlanId.allCases {
            XCTAssertGreaterThan(
                PlanCatalogue.priceCents(plan, .appStore),
                PlanCatalogue.priceCents(plan, .web),
                plan.rawValue
            )
            XCTAssertGreaterThanOrEqual(PlanCatalogue.appStoreUplift(plan), 0.14, plan.rawValue)
            XCTAssertLessThanOrEqual(PlanCatalogue.appStoreUplift(plan), 0.16, plan.rawValue)
        }
    }

    func testProductIdIsDerivedFromThePlanRatherThanTyped() {
        XCTAssertEqual(appStoreProductId(.monthly), "app.dossier.cloud.monthly")
        XCTAssertEqual(Set(PlanId.allCases.map { appStoreProductId($0) }).count, PlanId.allCases.count)
    }

    // MARK: - Status

    func testStatusesMatchTheContract() throws {
        let fixtures = try Self.loadFixtures()
        for row in fixtures.statuses {
            let status = Entitlements.status(of: row.record, now: row.now)
            XCTAssertEqual(status, row.status, row.name)
            XCTAssertEqual(status.entitles, row.entitled, row.name)
        }
    }

    func testOnlyActiveAndGraceEntitle() {
        XCTAssertEqual(EntitlementStatus.allCases.filter(\.entitles), [.active, .grace])
    }

    /// The refund criterion. An ordering mistake here keeps selling cloud runs to
    /// someone who already has their money back.
    func testRevocationBeatsAnUnexpiredPeriod() throws {
        let fixtures = try Self.loadFixtures()
        let refunded = try XCTUnwrap(fixtures.namedRecords["appleRefunded"])
        XCTAssertGreaterThan(refunded.currentPeriodEnd, fixtures.now)
        XCTAssertEqual(Entitlements.status(of: refunded, now: fixtures.now), .revoked)

        let unrevoked = EntitlementRecord(
            source: refunded.source,
            sourceKey: refunded.sourceKey,
            planId: refunded.planId,
            currentPeriodEnd: refunded.currentPeriodEnd,
            graceUntil: refunded.graceUntil,
            revokedAt: nil,
            cancelAtPeriodEnd: refunded.cancelAtPeriodEnd
        )
        XCTAssertEqual(Entitlements.status(of: unrevoked, now: fixtures.now), .active)
    }

    // MARK: - Reconciliation

    func testReconciliationsMatchTheContract() throws {
        let fixtures = try Self.loadFixtures()
        for row in fixtures.reconciliations {
            let result = Entitlements.reconcile(
                try Self.records(row.recordKeys, from: fixtures), now: row.now)
            if let winner = row.winner {
                let held = try XCTUnwrap(result.entitlement, row.name)
                XCTAssertEqual(held.source, winner.source, row.name)
                XCTAssertEqual(held.planId, winner.planId, row.name)
                XCTAssertEqual(held.until, winner.until, row.name)
                XCTAssertEqual(held.status, winner.status, row.name)
            } else {
                XCTAssertNil(result.entitlement, row.name)
            }
            XCTAssertEqual(result.alsoActive.count, row.alsoActive, row.name)
            XCTAssertEqual(result.cloud.available, row.cloudAvailable, row.name)
            XCTAssertEqual(result.cloud.unavailableReason, row.cloudReason, row.name)
        }
    }

    func testTheOrderRecordsArriveInChangesNothing() throws {
        let fixtures = try Self.loadFixtures()
        let forward = try Self.records(["appleMonthly", "stripeAnnual"], from: fixtures)
        let backward = Array(forward.reversed())
        XCTAssertEqual(
            Entitlements.reconcile(forward, now: fixtures.now),
            Entitlements.reconcile(backward, now: fixtures.now)
        )
    }

    /// The brief's first criterion, on the surface that has to honour it: an App
    /// Store purchase entitles, and nothing about that requires a second sale.
    func testAnAppStorePurchaseEntitlesWithNoSecondSale() throws {
        let fixtures = try Self.loadFixtures()
        let result = Entitlements.reconcile(
            try Self.records(["appleMonthly"], from: fixtures), now: fixtures.now)
        XCTAssertTrue(result.cloud.available)
        XCTAssertTrue(Entitlements.purchaseOffer(result, platform: .web).plans.isEmpty)
        XCTAssertTrue(Entitlements.purchaseOffer(result, platform: .appStore).plans.isEmpty)
    }

    // MARK: - Offers

    func testOffersMatchTheContract() throws {
        let fixtures = try Self.loadFixtures()
        for row in fixtures.offers {
            let offer = Entitlements.purchaseOffer(
                Entitlements.reconcile(
                    try Self.records(row.recordKeys, from: fixtures), now: fixtures.now),
                platform: row.platform
            )
            XCTAssertEqual(offer.plans.count, row.planCount, row.name)
            switch offer {
            case let .offer(plans, note):
                XCTAssertEqual(row.kind, "offer", row.name)
                XCTAssertEqual(plans.first?.price, row.firstPrice, row.name)
                XCTAssertEqual(note, row.note, row.name)
            case let .entitled(_, manageAt, note):
                XCTAssertEqual(row.kind, "entitled", row.name)
                XCTAssertEqual(manageAt, row.manageAt, row.name)
                XCTAssertFalse(note.isEmpty, row.name)
            case let .manageElsewhere(_, manageAt, note):
                XCTAssertEqual(row.kind, "manage-elsewhere", row.name)
                XCTAssertEqual(manageAt, row.manageAt, row.name)
                XCTAssertFalse(note.isEmpty, row.name)
            }
        }
    }

    /// "The app must never sell the same entitlement twice", as a property
    /// rather than as a check on one screen.
    func testNobodyEntitledIsEverOfferedAPlan() throws {
        let fixtures = try Self.loadFixtures()
        for keys in [["stripeMonthly"], ["appleMonthly"], ["stripePastDue"], ["stripeAnnual"]] {
            for platform in BillingPlatform.allCases {
                let offer = Entitlements.purchaseOffer(
                    Entitlements.reconcile(
                        try Self.records(keys, from: fixtures), now: fixtures.now),
                    platform: platform
                )
                XCTAssertTrue(offer.plans.isEmpty, "\(keys) on \(platform.rawValue)")
                if case .offer = offer { XCTFail("\(keys) was offered plans on \(platform.rawValue)") }
            }
        }
    }

    // MARK: - The chip

    func testChipsMatchTheContract() throws {
        let fixtures = try Self.loadFixtures()
        for row in fixtures.chips {
            let chip = Entitlements.statusChip(
                Entitlements.reconcile(
                    try Self.records(row.recordKeys, from: fixtures), now: fixtures.now
                ).entitlement
            )
            XCTAssertEqual(chip.text, row.text, row.name)
            XCTAssertEqual(chip.tone, row.tone, row.name)
        }
    }

    /// DESIGN.md §2: `--info` marks provenance and never status, so there is no
    /// `info` tone for a client to reach for.
    func testThereAreOnlyTheTwoTonesTheMockDraws() {
        XCTAssertEqual(StatusChipTone.allCases.map(\.rawValue).sorted(), ["neutral", "ok"])
    }
}
