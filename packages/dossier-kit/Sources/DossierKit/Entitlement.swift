import Foundation

/// The entitlement — the Swift half of `packages/contract/src/entitlement.ts`.
///
/// The phone is the surface where the second till exists. Apple requires
/// StoreKit for a digital subscription consumed in its app, so the iPhone cannot
/// use the Stripe flow — but a user who subscribes here must be entitled on the
/// web, and a user who already subscribed on the web must not be sold it again
/// from this screen.
///
/// Both halves of that are decided by the same rules the server uses, pinned to
/// them by `packages/contract/src/entitlement.fixtures.json`. That matters more
/// here than for the ledger: a ledger that disagrees renders a wrong number,
/// whereas a paywall that disagrees takes money for something already owned.
///
/// This file is pure. `SubscriptionPurchasing` is the seam the StoreKit 2
/// adapter sits behind, so every rule below is testable without an App Store
/// connection, a sandbox account or a signed build.

// MARK: - The catalogue

public enum PlanId: String, Codable, CaseIterable, Sendable {
    case monthly, quarterly, annual
}

/// Which till a price is quoted at — not which device. An iPad and an iPhone buy
/// at the same App Store price.
public enum BillingPlatform: String, Codable, CaseIterable, Sendable {
    case web
    case appStore = "app-store"
}

public struct PlanDescriptor: Sendable, Equatable {
    public let id: PlanId
    public let label: String
    public let months: Int
    public let webCents: Cents
    /// A separate number, never `webCents * 1.15`: App Store price points are a
    /// rounded ladder, and the mock's quarterly lands on 14.85% rather than 15%.
    public let appStoreCents: Cents
}

public enum PlanCatalogue {
    /// Verbatim from `dossier-ios-mock.html`'s paywall and the web mock's
    /// `/pricing` card.
    public static let all: [PlanDescriptor] = [
        PlanDescriptor(id: .monthly, label: "Monthly", months: 1, webCents: 1200, appStoreCents: 1380),
        PlanDescriptor(id: .quarterly, label: "Quarterly", months: 3, webCents: 3300, appStoreCents: 3790),
        PlanDescriptor(id: .annual, label: "Annual", months: 12, webCents: 12000, appStoreCents: 13800),
    ]

    public static func descriptor(_ id: PlanId) -> PlanDescriptor {
        // `PlanId` is the enum over `all`, so this is unreachable; the
        // precondition keeps every call site non-optional rather than pushing a
        // `?` through the whole paywall.
        guard let found = all.first(where: { $0.id == id }) else {
            preconditionFailure("Unknown plan: \(id.rawValue)")
        }
        return found
    }

    public static func priceCents(_ id: PlanId, _ platform: BillingPlatform) -> Cents {
        let plan = descriptor(id)
        return platform == .appStore ? plan.appStoreCents : plan.webCents
    }

    /// `$12.00`, `$13.80`. A subscription price is a fact, never a band.
    public static func formatPrice(_ id: PlanId, _ platform: BillingPlatform) -> String {
        Money.format(priceCents(id, platform), .exact)
    }

    /// What the App Store price actually carries over the web price.
    public static func appStoreUplift(_ id: PlanId) -> Double {
        let plan = descriptor(id)
        return Double(plan.appStoreCents - plan.webCents) / Double(plan.webCents)
    }

    /// The other till's price, disclosed. The asymmetric formatting is the
    /// mocks' own: the web quotes exactly because a buyer is comparing two
    /// numbers, the phone rounds because it is explaining a difference.
    public static func crossPlatformNote(_ id: PlanId, _ platform: BillingPlatform) -> String {
        let plan = descriptor(id)
        switch platform {
        case .appStore:
            return "\(Money.format(plan.webCents, .compact)) on the web. The difference is Apple's cut."
        case .web:
            return "\(Money.format(plan.appStoreCents, .exact)) on the App Store"
        }
    }
}

// MARK: - The copy, stated once

public enum EntitlementCopy {
    /// Why cloud cannot take work. One sentence across three clients, for the
    /// same reason `Ledger.basisNote` is one: a user who checks two clients must
    /// not read two claims.
    public static let cloudUnavailable = "Cloud runs need a subscription. Your own Macs stay free."

    public static let freeTier =
        "Priced to cover sandbox cost, not to profit. Running on your own Mac stays free, for ever — as does pointing the apps at your own deployment."

    /// The paywall's footnote, and the promise this file implements.
    public static let oneEntitlement =
        "One subscription entitles you on iPhone, iPad, Mac and the web — bought once, wherever you buy it."
}

// MARK: - What a till told us

public enum EntitlementSource: String, Codable, CaseIterable, Sendable {
    case stripe, apple
}

public struct EntitlementRecord: Codable, Equatable, Sendable {
    public let source: EntitlementSource
    /// The till's own id — Stripe's `sub_…`, Apple's `originalTransactionId`.
    public let sourceKey: String
    public let planId: PlanId
    /// Epoch ms. Access runs UP TO this instant and not through it.
    public let currentPeriodEnd: Int
    /// Set while a failed payment is being retried; nil otherwise.
    public let graceUntil: Int?
    /// A refund, chargeback or Apple `REVOKE`. Terminal — presence is the fact.
    public let revokedAt: Int?
    public let cancelAtPeriodEnd: Bool

    public init(
        source: EntitlementSource,
        sourceKey: String,
        planId: PlanId,
        currentPeriodEnd: Int,
        graceUntil: Int? = nil,
        revokedAt: Int? = nil,
        cancelAtPeriodEnd: Bool = false
    ) {
        self.source = source
        self.sourceKey = sourceKey
        self.planId = planId
        self.currentPeriodEnd = currentPeriodEnd
        self.graceUntil = graceUntil
        self.revokedAt = revokedAt
        self.cancelAtPeriodEnd = cancelAtPeriodEnd
    }

    /// The last instant this record could entitle, ignoring revocation.
    public var accessUntil: Int { max(currentPeriodEnd, graceUntil ?? 0) }
}

// MARK: - Status

public enum EntitlementStatus: String, Codable, CaseIterable, Sendable {
    case active, grace, lapsed, revoked

    /// The one place that decides which statuses buy cloud runs. Grace is
    /// entitled: both tills retry a failed payment for days, and cutting access
    /// the instant a card bounces refuses runs to people whose bank is slow.
    public var entitles: Bool { self == .active || self == .grace }
}

public enum Entitlements {
    /// Derived, never stored. A persisted `active` is a lie the moment the clock
    /// passes it.
    ///
    /// Revocation is checked FIRST. A refund inside a paid period must remove
    /// access immediately, and an ordering mistake here keeps selling cloud runs
    /// to someone who already has their money back.
    public static func status(of record: EntitlementRecord, now: Int) -> EntitlementStatus {
        if record.revokedAt != nil { return .revoked }
        if now < record.currentPeriodEnd { return .active }
        if let grace = record.graceUntil, now < grace { return .grace }
        return .lapsed
    }
}

// MARK: - The reconciled answer

public struct Entitlement: Equatable, Sendable {
    public let planId: PlanId
    public let source: EntitlementSource
    /// Only ever `.active` or `.grace` — an `Entitlement` that does not entitle
    /// is not one.
    public let status: EntitlementStatus
    public let until: Int
    public let cancelAtPeriodEnd: Bool
}

/// What the fleet's cloud row is built from.
public struct CloudAccess: Equatable, Sendable {
    public let available: Bool
    /// Why it cannot take work, when it cannot. Stated, never blank.
    public let unavailableReason: String?
}

public struct Reconciliation: Equatable, Sendable {
    public let entitlement: Entitlement?
    /// Every OTHER record entitling right now. Carried rather than discarded
    /// because a user who double-subscribed is paying twice and has a right to
    /// be told so.
    public let alsoActive: [Entitlement]
    public let cloud: CloudAccess
}

extension Entitlements {
    /// Two tills, one answer: the record whose access runs LATEST wins, and
    /// Apple on a tie.
    ///
    /// The rule is about who can be refunded, not who is senior. Only Apple can
    /// revoke without asking us first, and picking the latest expiry means a
    /// user who bought at both tills keeps the access they actually paid for
    /// until the last day either receipt covers — the only rule that never takes
    /// away something already bought. The tie-break makes it total: two records
    /// expiring in the same millisecond must not resolve by array order.
    public static func reconcile(_ records: [EntitlementRecord], now: Int) -> Reconciliation {
        let entitling = records
            .map { (record: $0, status: status(of: $0, now: now)) }
            .filter { $0.status.entitles }

        guard !entitling.isEmpty else {
            return Reconciliation(
                entitlement: nil,
                alsoActive: [],
                cloud: CloudAccess(available: false, unavailableReason: EntitlementCopy.cloudUnavailable)
            )
        }

        let ranked = entitling.sorted { left, right in
            if left.record.accessUntil != right.record.accessUntil {
                return left.record.accessUntil > right.record.accessUntil
            }
            if left.record.source == right.record.source { return false }
            return left.record.source == .apple
        }

        let held = ranked.map { pair in
            Entitlement(
                planId: pair.record.planId,
                source: pair.record.source,
                status: pair.status,
                until: pair.record.accessUntil,
                cancelAtPeriodEnd: pair.record.cancelAtPeriodEnd
            )
        }

        return Reconciliation(
            entitlement: held.first,
            alsoActive: Array(held.dropFirst()),
            cloud: CloudAccess(available: true, unavailableReason: nil)
        )
    }
}

// MARK: - What a paywall may show

/// Where a subscription is cancelled or changed. Never both.
public enum ManageTarget: String, Codable, CaseIterable, Sendable {
    case stripePortal = "stripe-portal"
    case appStoreSettings = "app-store-settings"

    public static func forSource(_ source: EntitlementSource) -> ManageTarget {
        source == .apple ? .appStoreSettings : .stripePortal
    }
}

public struct PlanOffer: Equatable, Sendable {
    public let planId: PlanId
    public let label: String
    public let priceCents: Cents
    /// Pre-formatted, so two clients cannot format one price two ways.
    public let price: String
    public let crossPlatformNote: String
}

/// What a paywall is allowed to render.
///
/// **Only `.offer` carries plans.** An entitled caller cannot reach a plan list,
/// so a Subscribe button cannot be drawn for someone who already holds the
/// entitlement — "never sold the same entitlement twice" enforced by the
/// compiler rather than by remembering to check a flag.
///
/// `.manageElsewhere` is the case the two-till problem needs: a user entitled
/// through Stripe opening this paywall is shown their status and told where to
/// manage it, because StoreKit cannot cancel a Stripe subscription and selling
/// here would be the second sale.
public enum PurchaseOffer: Equatable, Sendable {
    case offer(plans: [PlanOffer], freeTierNote: String)
    case entitled(Entitlement, manageAt: ManageTarget, note: String)
    case manageElsewhere(Entitlement, manageAt: ManageTarget, note: String)

    /// The plans, or none. Deliberately the only accessor — a caller that wants
    /// to draw a price list gets an empty one when the user is entitled.
    public var plans: [PlanOffer] {
        if case let .offer(plans, _) = self { return plans }
        return []
    }
}

extension Entitlements {
    public static func purchaseOffer(
        _ reconciliation: Reconciliation,
        platform: BillingPlatform
    ) -> PurchaseOffer {
        guard let held = reconciliation.entitlement else {
            let plans = PlanCatalogue.all.map { plan in
                PlanOffer(
                    planId: plan.id,
                    label: plan.label,
                    priceCents: PlanCatalogue.priceCents(plan.id, platform),
                    price: PlanCatalogue.formatPrice(plan.id, platform),
                    crossPlatformNote: PlanCatalogue.crossPlatformNote(plan.id, platform)
                )
            }
            return .offer(
                plans: plans,
                freeTierNote: platform == .appStore
                    ? EntitlementCopy.oneEntitlement
                    : EntitlementCopy.freeTier
            )
        }

        let manageAt = ManageTarget.forSource(held.source)
        let boughtHere = (held.source == .apple ? BillingPlatform.appStore : .web) == platform
        if boughtHere {
            return .entitled(held, manageAt: manageAt, note: EntitlementCopy.oneEntitlement)
        }
        return .manageElsewhere(held, manageAt: manageAt, note: manageElsewhereNote(manageAt))
    }

    static func manageElsewhereNote(_ target: ManageTarget) -> String {
        switch target {
        case .appStoreSettings:
            return "Subscribed on the App Store. Manage it in your Apple account settings — it already covers this device."
        case .stripePortal:
            return "Subscribed on the web. Manage it in your Dossier account — it already covers this device."
        }
    }
}

// MARK: - The chip

/// Two tones, and deliberately no `info` case: DESIGN.md §2 reserves `--info`
/// for provenance, never status.
public enum StatusChipTone: String, Codable, CaseIterable, Sendable {
    case ok, neutral
}

public struct StatusChip: Equatable, Sendable {
    public let text: String
    public let tone: StatusChipTone
}

extension Entitlements {
    /// `Subscribed · monthly` / `No subscription`, as the web mock writes them.
    public static func statusChip(_ entitlement: Entitlement?) -> StatusChip {
        guard let entitlement else { return StatusChip(text: "No subscription", tone: .neutral) }
        return StatusChip(text: "Subscribed · \(entitlement.planId.rawValue)", tone: .ok)
    }
}

// MARK: - The StoreKit seam

/// A transaction Apple signed, carried as the signed document and nothing else.
///
/// **There is deliberately no accessor for the plan, the expiry or the price.**
/// A caller that could read those off this could grant from it, and then the
/// device would be the authority on what it bought — which is the one thing this
/// whole path exists to prevent. The JWS goes to the server; the server decides;
/// the phone renders the answer it gets back.
///
/// This is the same technique `PurchaseOffer` already uses: make the wrong call
/// impossible to write, rather than document that it is wrong.
///
/// `id` is internal on purpose. It is how the adapter finds this transaction
/// again in order to *finish* it, which is bookkeeping — never an input to a
/// decision about entitlement.
public struct SignedTransaction: Sendable, Equatable {
    public let jws: String
    let id: UInt64

    public init(jws: String, id: UInt64) {
        self.jws = jws
        self.id = id
    }
}

/// What came back from asking to buy.
///
/// Four cases because there are four things that happen, and three of them are
/// not failures. Cancelling is a decision. A deferred purchase is a parent who
/// has not answered yet. Only `unknown` is "something we do not understand", and
/// it still never grants anything.
public enum PurchaseOutcome: Sendable, Equatable {
    /// Apple took the money. Nothing is entitled until the server says so.
    case purchased(SignedTransaction)
    /// The person changed their mind. Not an error, and nothing to report.
    case cancelled
    /// Ask to Buy, or SCA. The approval arrives later through `updates()`.
    case deferred
    /// Including a transaction whose own signature did not check out on device.
    case unknown
}

/// What the paywall needs from StoreKit, and nothing more.
///
/// A protocol rather than a direct `Product.products(for:)` call so every rule
/// above is testable without an App Store connection. The concrete adapter
/// (`StoreKitSubscriptions`) is the only thing in this package that cannot be
/// exercised by `swift test`, and it is deliberately thin for that reason:
/// everything it would be tempting to put there — which plans to show, what they
/// cost, whether to show them at all — is already decided here.
///
/// There is deliberately no counterpart here to the server's
/// `mergeEntitlementRecord`. Folding a notification into a stored record — the
/// out-of-order and refund-then-resubscribe rules — is the server's job, because
/// only the server sees both tills. A device that merged as well would be a
/// second implementation of the rule with a partial view of the facts.
///
/// **Nothing on this protocol produces an `EntitlementRecord`.** It used to, and
/// that was the defect: a client holding the type the reconciler grants from is
/// a client one line away from granting. Everything here carries the signed
/// document instead.
public protocol SubscriptionPurchasing: Sendable {
    /// The product ids the App Store knows, one per plan.
    func productIds() -> [PlanId: String]

    /// Buy. `accountToken` is the UUID that ties an App Store purchase to a
    /// Dossier account — it comes back on every transaction and every server
    /// notification for the subscription, and it is what makes "subscribed on
    /// iOS, entitled on the web" true rather than aspirational.
    ///
    /// **This does not finish the transaction.** See `finish(_:)`.
    func purchase(_ plan: PlanId, accountToken: UUID?) async throws -> PurchaseOutcome

    /// What StoreKit already believes this Apple ID owns, as signed documents to
    /// be submitted — never as records to be trusted. A device's local view
    /// cannot see a web subscription, so it is one input to the server's answer
    /// rather than the answer.
    func currentEntitlements() async -> [SignedTransaction]

    /// Transactions Apple is still redelivering because nothing has finished
    /// them. Drained at launch: this is the recovery path.
    func unfinished() async -> [SignedTransaction]

    /// Tell Apple this transaction is done with.
    ///
    /// **Called only after the server has granted.** An unfinished transaction is
    /// redelivered on every launch until it is finished, which is not a leak to
    /// be tidied away — it is the entire reason a purchase that succeeded at
    /// Apple and failed to reach us is recoverable rather than lost.
    func finish(_ transaction: SignedTransaction) async

    /// Transactions arriving for the lifetime of the process: an Ask to Buy a
    /// parent approves an hour later, a renewal, a purchase made on another
    /// device.
    func updates() -> AsyncStream<SignedTransaction>

    /// Ask Apple to re-deliver this Apple ID's transactions.
    ///
    /// **Only ever on an explicit tap.** It prompts for the App Store password,
    /// and a prompt on launch is how a person learns to dismiss prompts.
    func sync() async throws
}

/// The product id for a plan, as it is registered in App Store Connect.
///
/// Derived from the plan id rather than stored as a free string so a typo cannot
/// silently make one tier unbuyable — the failure would be a paywall whose
/// Annual button does nothing, which is invisible until someone tries it.
public func appStoreProductId(_ plan: PlanId, groupPrefix: String = "app.dossier.cloud") -> String {
    "\(groupPrefix).\(plan.rawValue)"
}
