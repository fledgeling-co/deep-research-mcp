import Foundation
import StoreKit

/// The StoreKit 2 adapter — the only part of this package that `swift test`
/// cannot exercise.
///
/// That is a real gap and it is stated rather than papered over: `Product` and
/// `Transaction` need a StoreKit test configuration and a signed build, neither
/// of which this gate has. The mitigation is that everything worth getting wrong
/// has already been decided in `Entitlement.swift` and is tested there against
/// the same fixtures the server reads — which plans exist, what they cost,
/// whether to show them at all, and what a refund does. What is left here is
/// translation, kept deliberately thin so that the untested surface is small.
///
/// Two rules it does hold to:
///
/// **Verification is not optional.** `VerificationResult.unverified` is dropped,
/// never unwrapped. An unverified transaction is a claim by the device about
/// what it bought, and the device is not the authority on that.
///
/// **The local view is never the whole answer.** `currentEntitlements` reports
/// what this Apple ID owns, which cannot see a Stripe subscription. It is merged
/// with the server's records through `Entitlements.reconcile`, and a paywall
/// driven by StoreKit alone would sell a second subscription to a web
/// subscriber.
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

    /// Buy, and return the record the purchase established — or nil when the
    /// user cancelled or the purchase is pending parental approval.
    ///
    /// `accountToken` is what ties the purchase to a Dossier account. Apple
    /// echoes it on every transaction and every server notification for the
    /// subscription, so it is the mechanism that makes "subscribed on iOS,
    /// entitled on the web" true. A purchase made before the phone has an
    /// account passes nil; the server binds that record to its
    /// `originalTransactionId` and lets an account adopt it later.
    public func purchase(_ plan: PlanId, accountToken: UUID?) async throws -> EntitlementRecord? {
        let id = appStoreProductId(plan, groupPrefix: groupPrefix)
        guard let product = try await Product.products(for: [id]).first else { return nil }

        var options: Set<Product.PurchaseOption> = []
        if let accountToken { options.insert(.appAccountToken(accountToken)) }

        let result = try await product.purchase(options: options)
        switch result {
        case let .success(verification):
            guard case let .verified(transaction) = verification else { return nil }
            await transaction.finish()
            return Self.record(from: transaction, plan: plan)
        case .userCancelled:
            return nil
        case .pending:
            // Ask-to-Buy and SCA both land here. There is nothing to record: the
            // entitlement arrives later as a server notification, which is the
            // path that would have granted it anyway.
            return nil
        @unknown default:
            return nil
        }
    }

    public func currentEntitlements() async -> [EntitlementRecord] {
        var records: [EntitlementRecord] = []
        for await verification in Transaction.currentEntitlements {
            guard case let .verified(transaction) = verification else { continue }
            guard let plan = planFor(productId: transaction.productID) else { continue }
            records.append(Self.record(from: transaction, plan: plan))
        }
        return records
    }

    private func planFor(productId: String) -> PlanId? {
        PlanId.allCases.first { appStoreProductId($0, groupPrefix: groupPrefix) == productId }
    }

    private static func record(from transaction: StoreKit.Transaction, plan: PlanId) -> EntitlementRecord {
        EntitlementRecord(
            source: .apple,
            sourceKey: String(transaction.originalID),
            planId: plan,
            // A subscription always carries an expiry; a missing one would mean a
            // non-renewing product reached this path, and treating that as
            // "entitled for ever" is the wrong way to be wrong.
            currentPeriodEnd: millis(transaction.expirationDate) ?? 0,
            // StoreKit does not expose the billing-retry window on the
            // transaction — `gracePeriodExpiresDate` arrives on the server
            // notification's renewal info, so the server owns grace and the
            // device never invents one.
            graceUntil: nil,
            revokedAt: millis(transaction.revocationDate),
            // Likewise: auto-renew state lives in renewal info, not here.
            cancelAtPeriodEnd: false
        )
    }

    private static func millis(_ date: Date?) -> Int? {
        guard let date else { return nil }
        return Int((date.timeIntervalSince1970 * 1000).rounded())
    }
}
