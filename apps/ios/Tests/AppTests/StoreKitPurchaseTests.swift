import XCTest
import StoreKit
import StoreKitTest
import DossierKit
@testable import Dossier

/// The adapter, against real StoreKit, with no Team ID and no App Store Connect.
///
/// `Dossier.storekit` is a **local** StoreKit configuration. The simulator serves
/// products from it, so this suite exercises `StoreKitSubscriptions` — the one
/// type in `dossier-kit` that `swift test` cannot reach — against the real
/// `Product` and `Transaction` APIs rather than against a stand-in.
///
/// **What this proves:**
///
/// - Every plan in the catalogue is buyable. A product id that no longer matches
///   is a tier whose button silently does nothing, which is invisible until
///   somebody tries it.
/// - `purchase` returns a `SignedTransaction` carrying a real JWS, and returns
///   `.deferred` for Ask to Buy rather than a record.
/// - **The transaction is still unfinished after a purchase**, asserted against
///   StoreKit's own bookkeeping rather than against our belief about it. That is
///   the single property the recovery path depends on.
/// - `finish` closes it, and only then.
///
/// **What it does NOT prove, and cannot:**
///
/// - Anything about the real App Store. `SKTestSession` signs its transactions
///   with a *local* test certificate, not Apple's production chain, so the
///   server's pinned-root verifier rejects a simulator JWS **by design**. The
///   two halves are proved separately: the server's verifier has its own
///   positive path in `billing.apple-chain.spec.ts`, against a generated CA.
/// - That a real purchase clears, that App Store Server Notifications arrive, or
///   that App Store Connect's price ladder matches this catalogue. Those need a
///   paid Team ID, a configured notification URL, and a human.
///
/// A real-device purchase remains a human's, like every other device-gated item
/// in this fleet.
final class StoreKitPurchaseTests: XCTestCase {

    private var session: SKTestSession!
    private let subscriptions = StoreKitSubscriptions()

    override func setUpWithError() throws {
        try super.setUpWithError()
        session = try SKTestSession(configurationFileNamed: "Dossier")
        session.resetToDefaultState()
        session.clearTransactions()
        // Nobody is here to tap "Buy". This is what makes a purchase drivable at
        // all, and it is the only thing about these tests that is not real.
        session.disableDialogs = true
    }

    override func tearDown() {
        session = nil
        super.tearDown()
    }

    // MARK: - The catalogue is buyable

    /// A tier the App Store does not know is a button that does nothing, and
    /// nothing else in this repo can see the difference.
    func testEveryPlanInTheCatalogueResolvesToAProduct() async throws {
        let ids = subscriptions.productIds()
        XCTAssertEqual(ids.count, PlanId.allCases.count)

        let products = try await Product.products(for: Array(ids.values))

        XCTAssertEqual(
            Set(products.map(\.id)), Set(ids.values),
            "a plan in the catalogue has no product in the StoreKit configuration"
        )
        for product in products {
            XCTAssertEqual(product.type, .autoRenewable,
                           "\(product.id) is not an auto-renewable subscription")
        }
    }

    /// The configuration's prices are the App Store column of the shipped
    /// catalogue — the +15% the owner asked for, checked rather than assumed.
    func testTheConfigurationPricesMatchTheShippedCatalogue() async throws {
        let ids = subscriptions.productIds()
        let products = try await Product.products(for: Array(ids.values))
        let byId = Dictionary(uniqueKeysWithValues: products.map { ($0.id, $0) })

        for plan in PlanId.allCases {
            let descriptor = PlanCatalogue.descriptor(plan)
            guard let product = byId[appStoreProductId(plan)] else {
                return XCTFail("no product for \(plan.rawValue)")
            }
            let expected = Decimal(descriptor.appStoreCents) / 100
            XCTAssertEqual(product.price, expected,
                           "\(plan.rawValue) is priced \(product.price) here and \(expected) in the catalogue")
        }
    }

    // MARK: - The property the recovery path depends on

    /// **A purchase does not finish its own transaction.**
    ///
    /// Asserted against `Transaction.unfinished`, which is StoreKit's own record
    /// of what it will redeliver — not against anything this code believes. If
    /// `purchase` ever finishes again, this fails, and the failure is the exact
    /// defect: a grant that then fails would lose the purchase for good.
    ///
    /// Both directions in one case, deliberately. "It is still open" passes
    /// vacuously against a broken reader that always returns empty, and "it is
    /// closed after finishing" passes vacuously against the same one. Only the
    /// pair distinguishes the implementation from the instrument.
    ///
    /// Polled because `Transaction.unfinished` is eventually consistent: the
    /// transaction reaches it shortly after the purchase resolves, not
    /// synchronously with it.
    func testAPurchaseLeavesItsTransactionUnfinishedUntilItIsFinished() async throws {
        let outcome = try await subscriptions.purchase(.monthly, accountToken: nil)

        guard case let .purchased(transaction) = outcome else {
            return XCTFail("expected a purchase, got \(outcome)")
        }
        // A real JWS: three dot-separated segments, signed by the test session.
        XCTAssertEqual(transaction.jws.split(separator: ".").count, 3)

        let stillOpen = await untilTransactionArrives()
        XCTAssertTrue(
            stillOpen,
            "StoreKit is no longer redelivering this transaction — a failed grant would lose it"
        )

        await subscriptions.finish(transaction)

        let after = await subscriptions.unfinished()
        XCTAssertTrue(after.isEmpty, "finishing did not close the transaction")
    }

    /// What this Apple ID owns, as documents to submit — the restore path's input.
    func testCurrentEntitlementsReportsWhatWasBought() async throws {
        guard case let .purchased(transaction) =
                try await subscriptions.purchase(.annual, accountToken: nil) else {
            return XCTFail("expected a purchase")
        }
        await subscriptions.finish(transaction)

        let owned = await subscriptions.currentEntitlements()

        XCTAssertFalse(owned.isEmpty, "a finished subscription is still an entitlement")
        XCTAssertTrue(owned.allSatisfy { $0.jws.split(separator: ".").count == 3 })
    }

    // MARK: - Ask to Buy

    /// Deferred is a real outcome with a screen of its own, not an error.
    func testAskToBuyReturnsDeferredRatherThanARecord() async throws {
        session.askToBuyEnabled = true

        let outcome = try await subscriptions.purchase(.monthly, accountToken: nil)

        XCTAssertEqual(outcome, .deferred)
        // Nothing was charged, so there is nothing for Apple to redeliver.
        let stillOpen = await subscriptions.unfinished()
        XCTAssertTrue(stillOpen.isEmpty)
    }

    /// The approval a parent gives later becomes a transaction, which is what
    /// the deferred frame's promise rests on.
    ///
    /// Polled rather than read once: approval is asynchronous — StoreKit
    /// delivers the approved transaction on its own schedule, which is the very
    /// reason the app keeps a `Transaction.updates` listener alive for the
    /// process lifetime instead of waiting on the paywall. A single immediate
    /// read asserts the timing rather than the behaviour.
    func testAnApprovedAskToBuyBecomesATransaction() async throws {
        session.askToBuyEnabled = true
        _ = try await subscriptions.purchase(.monthly, accountToken: nil)

        let pending = session.allTransactions().filter { $0.state == .deferred }
        guard let awaiting = pending.first else {
            return XCTFail("no Ask to Buy transaction was recorded")
        }
        try session.approveAskToBuyTransaction(identifier: awaiting.identifier)

        // Approved, and now something Apple will hand over — unfinished, because
        // nothing has granted it yet.
        let arrived = await untilTransactionArrives()
        XCTAssertTrue(arrived, "an approved purchase never arrived as an open transaction")
    }

    /// Wait, briefly and boundedly, for StoreKit to hand over a transaction.
    /// Returns false rather than hanging, so the failure names itself.
    private func untilTransactionArrives(within seconds: Double = 10) async -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if !(await subscriptions.unfinished()).isEmpty { return true }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return false
    }
}
