import XCTest
import DossierKit
@testable import Dossier

/// The four failure paths, and the ordering the whole item rests on.
///
/// Driven through the `SubscriptionPurchasing` seam rather than through
/// StoreKit, deliberately and not as a shortcut. Two of the four — the network
/// dying mid-purchase and the app being killed between the purchase and the
/// grant — cannot be produced by `SKTestSession` at all: they are failures of
/// *our* server call and of process lifetime, which StoreKit has no opinion
/// about. What `SKTestSession` can produce is exercised against the real adapter
/// in `StoreKitPurchaseTests`.
///
/// So the split is: that suite proves the adapter translates StoreKit correctly,
/// and this one proves the app responds correctly to each translation. Neither
/// substitutes for the other and both are named in the report.
///
/// The property every case here is really about:
///
/// > **A purchase that succeeded at Apple and failed to grant here is
/// > recoverable, because nothing finishes the transaction until the server has
/// > granted.**

/// A purchaser that answers from a script and records the ORDER of what it was
/// asked to do.
///
/// Ordering is recorded rather than just membership because "submitted and
/// finished" is true of both the correct implementation and the broken one. Only
/// the sequence separates them.
final class ScriptedPurchaser: SubscriptionPurchasing, @unchecked Sendable {
    enum Event: Equatable {
        case purchased(PlanId)
        /// Identified by its JWS rather than its id: `SignedTransaction.id` is
        /// INTERNAL to DossierKit, so this module cannot read it — which is the
        /// encapsulation doing its job. The id exists to finish a transaction,
        /// never to decide anything, and a test that could read it would be
        /// reaching for exactly the accessor the design withholds.
        case finished(String)
        case syncedWithAppStore
    }

    private(set) var events: [Event] = []
    /// Transactions Apple is still redelivering. A submission that fails leaves
    /// its transaction here, which is what the recovery path reads.
    var pending: [SignedTransaction] = []
    var owned: [SignedTransaction] = []
    var outcome: PurchaseOutcome = .cancelled
    var thrownOnPurchase: (any Error)?

    private let continuation: AsyncStream<SignedTransaction>.Continuation
    private let stream: AsyncStream<SignedTransaction>

    init() {
        var escaped: AsyncStream<SignedTransaction>.Continuation?
        stream = AsyncStream { escaped = $0 }
        continuation = escaped!
    }

    /// Deliver a transaction the way Apple does an hour later.
    func deliver(_ transaction: SignedTransaction) {
        continuation.yield(transaction)
    }

    func productIds() -> [PlanId: String] {
        Dictionary(uniqueKeysWithValues: PlanId.allCases.map { ($0, appStoreProductId($0)) })
    }

    func purchase(_ plan: PlanId, accountToken: UUID?) async throws -> PurchaseOutcome {
        events.append(.purchased(plan))
        if let thrownOnPurchase { throw thrownOnPurchase }
        if case let .purchased(transaction) = outcome { pending.append(transaction) }
        return outcome
    }

    func currentEntitlements() async -> [SignedTransaction] { owned }

    func unfinished() async -> [SignedTransaction] { pending }

    func finish(_ transaction: SignedTransaction) async {
        events.append(.finished(transaction.jws))
        pending.removeAll { $0 == transaction }
    }

    func updates() -> AsyncStream<SignedTransaction> { stream }

    func sync() async throws { events.append(.syncedWithAppStore) }
}

@MainActor
final class PurchaseFlowTests: XCTestCase {

    private let base = URL(string: "https://api.example.test")!

    private func makeStore(
        _ purchaser: ScriptedPurchaser,
        _ transport: RecordingTransport
    ) -> AppStore {
        transport.body = Data(Self.entitledResponse.utf8)
        return AppStore(
            api: DossierAPI(baseURL: base, transport: transport,
                            credentials: InMemoryCredentialStore(seed: "cred-abc")),
            registrar: UnregisteredPush(reason: "not part of these cases"),
            purchases: purchaser
        )
    }

    private static let entitledResponse = """
    {"reconciliation":{"entitlement":null,"cloud":{"available":true,"unavailableReason":null}},\
    "offer":{"kind":"entitled","note":"You're subscribed.","manageAt":"app-store-settings"},\
    "chip":{"text":"Subscribed · monthly","tone":"ok"},"heldElsewhere":false}
    """

    private static let heldElsewhereResponse = """
    {"reconciliation":{"entitlement":null,"cloud":{"available":false,"unavailableReason":"held"}},\
    "offer":{"kind":"entitled","note":"In use elsewhere.","manageAt":"app-store-settings"},\
    "chip":{"text":"Subscribed · monthly","tone":"ok"},"heldElsewhere":true}
    """

    private let transaction = SignedTransaction(jws: "header.payload.signature", id: 4001)

    // MARK: - The happy path, and the order inside it

    /// The ordering assertion. Submit, then finish — never the other way.
    func testTheTransactionIsFinishedOnlyAfterTheServerHasGranted() async {
        let purchaser = ScriptedPurchaser()
        purchaser.outcome = .purchased(transaction)
        let transport = RecordingTransport()
        let store = makeStore(purchaser, transport)

        await store.subscribe(.monthly)

        XCTAssertEqual(purchaser.events, [.purchased(.monthly), .finished("header.payload.signature")])
        // One request, and it carried Apple's document rather than a plan name.
        XCTAssertEqual(transport.requests.count, 1)
        let body = String(data: transport.requests[0].httpBody ?? Data(), encoding: .utf8) ?? ""
        XCTAssertTrue(body.contains("header.payload.signature"))
        XCTAssertFalse(body.contains("monthly"), "the body named a plan; the server reads it from the signed document")
        XCTAssertEqual(store.purchaseState, .idle)
    }

    /// The paywall re-renders from the server's answer, not from its own belief.
    func testTheServerAnswerReplacesWhateverTheClientThought() async {
        let purchaser = ScriptedPurchaser()
        purchaser.outcome = .purchased(transaction)
        let store = makeStore(purchaser, RecordingTransport())

        await store.subscribe(.monthly)

        guard case let .loaded(view) = store.entitlement else {
            return XCTFail("the reply was not applied to the paywall")
        }
        // `.entitled` carries no plan list, so there is nothing left to sell —
        // the one-entitlement invariant, enforced by the server's own answer.
        guard case .entitled = view.offer else {
            return XCTFail("an entitled caller was still offered plans")
        }
    }

    // MARK: - Path 1 · the user cancels

    /// Cancelling is a decision, not a failure: nothing submitted, nothing
    /// finished, no error on screen.
    func testCancellingSubmitsNothingAndShowsNoError() async {
        let purchaser = ScriptedPurchaser()
        purchaser.outcome = .cancelled
        let transport = RecordingTransport()
        let store = makeStore(purchaser, transport)

        await store.subscribe(.monthly)

        XCTAssertEqual(purchaser.events, [.purchased(.monthly)])
        XCTAssertEqual(transport.requests.count, 0)
        XCTAssertEqual(store.purchaseState, .idle)
    }

    // MARK: - Path 2 · Ask to Buy

    /// Deferred draws the warn frame and REMOVES the button — a second tap would
    /// be a second request against a decision already asked for.
    func testADeferredPurchaseWaitsWithoutTheButton() async {
        let purchaser = ScriptedPurchaser()
        purchaser.outcome = .deferred
        let transport = RecordingTransport()
        let store = makeStore(purchaser, transport)

        await store.subscribe(.monthly)

        XCTAssertEqual(store.purchaseState, .deferred)
        XCTAssertFalse(store.purchaseState.showsProofButton)
        XCTAssertEqual(transport.requests.count, 0, "nothing to submit — nothing was charged")
    }

    /// And the approval arrives later, without the app being on that screen.
    func testAnApprovalArrivingLaterGrantsThroughTheUpdatesListener() async {
        let purchaser = ScriptedPurchaser()
        purchaser.outcome = .deferred
        let transport = RecordingTransport()
        let store = makeStore(purchaser, transport)
        store.startWatchingTransactions()
        await store.subscribe(.monthly)

        purchaser.deliver(transaction)
        await untilRequestsReach(1, transport)

        XCTAssertEqual(transport.requests.count, 1)
        XCTAssertTrue(purchaser.events.contains(.finished("header.payload.signature")))
    }

    // MARK: - Path 3 · the network dies mid-purchase

    /// **The case the item turns on.** Apple has the money; our call failed. The
    /// transaction must be left unfinished so Apple keeps redelivering it.
    func testAFailedGrantLeavesTheTransactionUnfinished() async {
        let purchaser = ScriptedPurchaser()
        purchaser.outcome = .purchased(transaction)
        let transport = RecordingTransport()
        transport.thrown = URLError(.networkConnectionLost)
        let store = makeStore(purchaser, transport)

        await store.subscribe(.monthly)

        XCTAssertEqual(purchaser.events, [.purchased(.monthly)])
        XCTAssertFalse(purchaser.events.contains(.finished("header.payload.signature")),
                       "the transaction was finished despite the grant failing — the purchase is now lost")
        let stillOpen = await purchaser.unfinished()
        XCTAssertEqual(stillOpen, [transaction], "Apple must still be redelivering it")
        XCTAssertEqual(store.purchaseState, .unconfirmed)
    }

    /// And retrying from that state converges rather than buying again.
    func testRetryingAfterAFailedGrantSubmitsTheSameTransactionAgain() async {
        let purchaser = ScriptedPurchaser()
        purchaser.outcome = .purchased(transaction)
        let transport = RecordingTransport()
        transport.thrown = URLError(.networkConnectionLost)
        let store = makeStore(purchaser, transport)
        await store.subscribe(.monthly)

        // Signal comes back.
        transport.thrown = nil
        await store.drainUnfinished()

        XCTAssertEqual(purchaser.events,
                       [.purchased(.monthly), .finished("header.payload.signature")],
                       "the retry did not buy again; it re-submitted what Apple was holding")
        XCTAssertEqual(store.purchaseState, .idle)
        let drained = await purchaser.unfinished()
        XCTAssertTrue(drained.isEmpty)
    }

    // MARK: - Path 4 · the app is killed between purchase and grant

    /// Identical mechanics to path 3, and that is the design rather than a
    /// coincidence: in both cases nothing finished the transaction, so the next
    /// launch drains it.
    func testANewLaunchDrainsAPurchaseTheLastOneNeverGranted() async {
        let purchaser = ScriptedPurchaser()
        purchaser.outcome = .purchased(transaction)
        let dying = RecordingTransport()
        dying.thrown = URLError(.networkConnectionLost)
        await makeStore(purchaser, dying).subscribe(.monthly)

        // The process ends here. A brand new store, over the same StoreKit state.
        let transport = RecordingTransport()
        let relaunched = makeStore(purchaser, transport)
        await relaunched.drainUnfinished()

        XCTAssertEqual(transport.requests.count, 1)
        XCTAssertTrue(purchaser.events.contains(.finished("header.payload.signature")))
        XCTAssertEqual(relaunched.purchaseState, .idle)
    }

    /// A launch with nothing pending must not flash a "finishing up" frame at
    /// somebody who never bought anything.
    func testALaunchWithNothingPendingChangesNothing() async {
        let purchaser = ScriptedPurchaser()
        let transport = RecordingTransport()
        let store = makeStore(purchaser, transport)

        await store.drainUnfinished()

        XCTAssertEqual(store.purchaseState, .idle)
        XCTAssertEqual(transport.requests.count, 0)
    }

    // MARK: - Held by another set of devices

    /// A refusal with words, and a 200. The transaction IS finished, because the
    /// answer is durable — redelivering it would produce the same answer for
    /// ever, and signing in is what resolves it.
    func testASubscriptionHeldElsewhereIsReportedRatherThanRetriedForEver() async {
        let purchaser = ScriptedPurchaser()
        purchaser.outcome = .purchased(transaction)
        let transport = RecordingTransport()
        let store = makeStore(purchaser, transport)
        transport.body = Data(Self.heldElsewhereResponse.utf8)

        await store.subscribe(.monthly)

        XCTAssertEqual(store.purchaseState, .heldElsewhere)
        XCTAssertFalse(store.purchaseState.showsProofButton, "there is nothing to buy again")
        XCTAssertTrue(purchaser.events.contains(.finished("header.payload.signature")))
        let closed = await purchaser.unfinished()
        XCTAssertTrue(closed.isEmpty, "a durable refusal is not retried for ever")
    }

    // MARK: - Restore

    func testRestoreSyncsThenSubmitsWhatThisAppleIdOwns() async {
        let purchaser = ScriptedPurchaser()
        purchaser.owned = [transaction]
        let transport = RecordingTransport()
        let store = makeStore(purchaser, transport)

        await store.restorePurchases()

        XCTAssertEqual(purchaser.events, [.syncedWithAppStore, .finished("header.payload.signature")])
        XCTAssertEqual(transport.requests.count, 1)
        XCTAssertEqual(
            transport.requests[0].url?.path, "/v1/billing/apple/transaction",
            "restore must go through the same server verification as a purchase"
        )
    }

    /// Nothing to restore is an answer, not a failure.
    func testRestoringNothingIsNotAnError() async {
        let purchaser = ScriptedPurchaser()
        let store = makeStore(purchaser, RecordingTransport())

        await store.restorePurchases()

        XCTAssertEqual(store.purchaseState, .idle)
    }

    // MARK: - The accent budget, as a property rather than an eyeballing

    /// One filled proof-red per viewport. The states are mutually exclusive and
    /// three of them draw the same button, so the paywall can never show two.
    func testExactlyOneRedMomentAndOnlyWhenThereIsSomethingToPress() {
        let states: [AppStore.PurchaseState] =
            [.idle, .inFlight(.monthly), .deferred, .confirming, .unconfirmed, .heldElsewhere]

        XCTAssertEqual(states.filter(\.showsProofButton).count, 3)
        XCTAssertEqual(AppStore.PurchaseState.idle.proofLabel, "Subscribe")
        XCTAssertEqual(AppStore.PurchaseState.inFlight(.monthly).proofLabel, "Contacting the App Store…")
        XCTAssertEqual(AppStore.PurchaseState.unconfirmed.proofLabel, "Try again")
        // The screen declares one red moment, and these three are one button.
        XCTAssertEqual(IOSScreen.paywall.filledRedMoments, ["Subscribe"])
    }

    // MARK: -

    /// The updates listener runs on its own task, so the assertion waits for it
    /// rather than assuming a scheduling order.
    private func untilRequestsReach(_ count: Int, _ transport: RecordingTransport) async {
        for _ in 0..<200 where transport.requests.count < count {
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
    }
}
