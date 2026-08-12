import Foundation
import StoreKit

/// The StoreKit 2 adapter — the only part of this package that `swift test`
/// cannot exercise.
///
/// That gap is real and it is narrowed rather than papered over. `Product` and
/// `Transaction` need a StoreKit configuration and a running app, so the
/// exercise happens one level up, in `apps/ios`'s test target, against
/// `Dossier.storekit` under `SKTestSession`. What is left here is translation,
/// kept deliberately thin so that the untested surface is small — everything
/// worth getting wrong (which plans exist, what they cost, whether to show them
/// at all, what a refund does) is decided in `Entitlement.swift` and tested
/// there.
///
/// Three rules it holds to, and the third is the one this file exists for:
///
/// **Verification is not optional.** `VerificationResult.unverified` is dropped,
/// never unwrapped. That check is a pre-filter and not an authority: the device
/// performs it on itself, so it saves a pointless round trip and grants nothing.
/// The real check is the server's.
///
/// **The device never produces an entitlement.** Every method here returns a
/// `SignedTransaction` — Apple's own document, carried whole. There is no
/// expression in this file that constructs an `EntitlementRecord`, which is what
/// makes "the phone cannot grant itself access" a property of the code rather
/// than a promise in a comment.
///
/// **`finish()` happens after the grant, never before.** It is not called here
/// at all; `finish(_:)` is a separate method the client calls once the server
/// has answered. An unfinished transaction is redelivered by StoreKit on every
/// launch until it is finished — that is not a leak to tidy away, it *is* the
/// recovery mechanism, and it is the only reason a purchase that succeeded at
/// Apple and failed to reach us is recoverable rather than lost.
public struct StoreKitSubscriptions: SubscriptionPurchasing {
    private let groupPrefix: String

    public init(groupPrefix: String = "app.dossier.cloud") {
        self.groupPrefix = groupPrefix
    }

    public func productIds() -> [PlanId: String] {
        var ids: [PlanId: String] = [:]
        for plan in PlanId.allCases {
            ids[plan] = appStoreProductId(plan, groupPrefix: groupPrefix)
        }
        return ids
    }

    /// Buy, and return the document Apple signed — never a record.
    ///
    /// `accountToken` is what ties the purchase to a Dossier account. Apple
    /// echoes it on every transaction and every server notification for the
    /// subscription, so it is the mechanism that makes "subscribed on iOS,
    /// entitled on the web" true. A purchase made before the phone has an
    /// account passes nil; the server binds that record to the fleet that bought
    /// it and lets an account claim it later.
    ///
    /// **Nothing is finished here.** The transaction stays open until the server
    /// has granted, so a failure anywhere between this line and that one leaves
    /// Apple redelivering it.
    public func purchase(_ plan: PlanId, accountToken: UUID?) async throws -> PurchaseOutcome {
        let id = appStoreProductId(plan, groupPrefix: groupPrefix)
        guard let product = try await Product.products(for: [id]).first else { return .unknown }

        var options: Set<Product.PurchaseOption> = []
        if let accountToken { options.insert(.appAccountToken(accountToken)) }

        let result = try await product.purchase(options: options)
        switch result {
        case let .success(verification):
            guard case let .verified(transaction) = verification else { return .unknown }
            return .purchased(Self.signed(verification, transaction))
        case .userCancelled:
            // A decision, not a failure. Nothing is submitted and nothing is
            // finished; the screen goes back to the offer without an error.
            return .cancelled
        case .pending:
            // Ask to Buy and SCA both land here. Nothing has been charged. The
            // approval, if it comes, arrives through `updates()`.
            return .deferred
        @unknown default:
            return .unknown
        }
    }

    public func currentEntitlements() async -> [SignedTransaction] {
        await collect(Transaction.currentEntitlements)
    }

    public func unfinished() async -> [SignedTransaction] {
        await collect(Transaction.unfinished)
    }

    /// Find this transaction again and close it.
    ///
    /// Matched by id against what Apple is still redelivering, rather than held
    /// as a live `Transaction` across an `await` — the grant happens in between,
    /// and a `Transaction` is not something to carry across a network call.
    ///
    /// Finishing something already finished is not an error and not a case worth
    /// branching on: it simply is not in `unfinished` any more, and the loop ends
    /// without doing anything. That matters because the recovery path can submit
    /// the same transaction more than once by design.
    public func finish(_ transaction: SignedTransaction) async {
        for await verification in Transaction.unfinished {
            guard case let .verified(open) = verification else { continue }
            if open.id == transaction.id {
                await open.finish()
                return
            }
        }
    }

    /// Everything Apple delivers for the lifetime of the process.
    ///
    /// This is what makes the deferred path work without the app being on the
    /// paywall: an Ask to Buy approved an hour later arrives here, as does a
    /// renewal and a purchase made on another device.
    public func updates() -> AsyncStream<SignedTransaction> {
        AsyncStream { continuation in
            let task = Task {
                for await verification in Transaction.updates {
                    guard case let .verified(transaction) = verification else { continue }
                    guard planFor(productId: transaction.productID) != nil else { continue }
                    continuation.yield(Self.signed(verification, transaction))
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Written `StoreKit.AppStore` rather than `AppStore` deliberately.
    ///
    /// `apps/ios` defines its own `AppStore` class, so inside that module the
    /// bare name resolves to the wrong type. This call lives here, in the
    /// package where `AppStore` unambiguously means StoreKit's — and is spelled
    /// out anyway, because the failure it prevents is a confusing one.
    public func sync() async throws {
        try await StoreKit.AppStore.sync()
    }

    private func collect(
        _ sequence: Transaction.Transactions
    ) async -> [SignedTransaction] {
        var found: [SignedTransaction] = []
        for await verification in sequence {
            guard case let .verified(transaction) = verification else { continue }
            // A product we do not sell cannot be one of our plans, and handing
            // it to the server would only be refused there.
            guard planFor(productId: transaction.productID) != nil else { continue }
            found.append(Self.signed(verification, transaction))
        }
        return found
    }

    private func planFor(productId: String) -> PlanId? {
        PlanId.allCases.first { appStoreProductId($0, groupPrefix: groupPrefix) == productId }
    }

    /// The signed document, plus the id needed to finish it later.
    ///
    /// `jwsRepresentation` is the whole point: it is Apple's signature over
    /// Apple's own claims, which is the only thing the server will believe.
    /// Decoding it here and sending the fields would be the device asserting
    /// what it bought.
    private static func signed(
        _ verification: VerificationResult<StoreKit.Transaction>,
        _ transaction: StoreKit.Transaction
    ) -> SignedTransaction {
        SignedTransaction(jws: verification.jwsRepresentation, id: transaction.id)
    }
}
