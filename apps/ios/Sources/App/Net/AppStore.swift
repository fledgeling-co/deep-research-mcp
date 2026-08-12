import Foundation
import SwiftUI
import DossierKit

/// What a surface knows about one thing it fetched.
///
/// Five cases, and every screen switches over all of them — which is how "every
/// async-data component renders loading, empty and error states, not just the
/// happy path" becomes a property of the type rather than a habit. `.offline` is
/// separate from `.failed` because the mocks draw it as a different screen: a
/// paused run is not a broken one, and nothing is re-charged.
enum Loadable<Value> {
    case idle
    case loading
    case loaded(Value)
    case offline(stale: Value?)
    case failed(APIError)

    var value: Value? {
        switch self {
        case let .loaded(value): return value
        case let .offline(stale): return stale
        case .idle, .loading, .failed: return nil
        }
    }

    var isLoading: Bool { if case .loading = self { return true }; return false }

    /// Whether this has ever been answered. Distinct from "is empty": showing
    /// "no transactions yet" before anything was fetched tells a person their
    /// spending history is gone.
    var hasAnswer: Bool { value != nil }
}

/// Conditional, because `DossierKit.LedgerPage` is `Codable` and not `Equatable`
/// — and adding a conformance to a merged shared package to satisfy a phone's
/// enum would be the tail wagging the dog.
extension Loadable: Equatable where Value: Equatable {}

/// One store for the whole app.
///
/// The UI holds no state the daemon owns — the lesson `APPS-00` carries from
/// lifeline, where the menubar app *reads* a status file and *writes* intent
/// files and can therefore never corrupt in-flight work. Here the equivalent is
/// narrower and the same in spirit: this store reads `apps/api` and posts
/// intents (start, stop, answer). It never decides what a run is doing.
@MainActor
final class AppStore: ObservableObject {
    @Published private(set) var fleet: Loadable<Fleet> = .idle
    @Published private(set) var runs: Loadable<[WireRun]> = .idle
    @Published private(set) var budgets: Loadable<[WireBudgetRow]> = .idle
    @Published private(set) var ledger: Loadable<LedgerPage> = .idle
    @Published private(set) var credits: Loadable<CreditsView> = .idle
    @Published private(set) var entitlement: Loadable<WireEntitlementView> = .idle
    @Published private(set) var settings: Loadable<SyncEnvelope> = .idle

    /// Nil until the app is paired. Every screen that needs the network checks
    /// this rather than discovering it through a 401.
    @Published private(set) var isPaired: Bool

    /// Server clock at the last read. Elapsed is computed against this so a
    /// phone with a skewed clock cannot print a wrong duration on the one screen
    /// whose whole claim is that it does not guess.
    @Published private(set) var serverNow: Date = .init()

    let api: DossierAPI

    /// How this phone registers for push.
    ///
    /// Injected, and defaulted to the real one, so a test can drive
    /// `registerForPush` without an entitlement — which matters more than usual
    /// here, because the entitlement is the one thing this branch cannot have
    /// (spec §8).
    private let registrar: any PushRegistrar

    /// How this phone buys.
    ///
    /// Injected, and defaulted to the real adapter, for the same reason
    /// `registrar` is: the concrete one needs StoreKit and a running app, and the
    /// four failure paths this item is actually about are far easier to drive
    /// through a stand-in than through a purchase dialog. The `SKTestSession`
    /// suite exercises the real one.
    private let purchases: any SubscriptionPurchasing

    init(api: DossierAPI,
         registrar: (any PushRegistrar)? = nil,
         purchases: (any SubscriptionPurchasing)? = nil) {
        self.api = api
        self.isPaired = api.isPaired
        self.purchases = purchases ?? StoreKitSubscriptions()
        #if canImport(UIKit)
        self.registrar = registrar ?? ApnsPushRegistrar(
            api: api,
            permissions: SystemPushPermissions(),
            tokens: RemoteNotificationTokens.shared
        )
        #else
        self.registrar = registrar ?? UnregisteredPush(reason: UnregisteredPush.unsigned)
        #endif
    }

    /// Everything the four tabs need, in one pass. Called on appear and on a
    /// pull-to-refresh; there is no timer, because a phone polling a research
    /// run every second is a battery cost for information that changes every
    /// few minutes.
    func refreshAll() async {
        guard isPaired else { return }
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.refreshFleet() }
            group.addTask { await self.refreshRuns() }
            group.addTask { await self.refreshSpend() }
        }
    }

    func refreshFleet() async {
        if case .idle = fleet { fleet = .loading }
        fleet = await load(fleet) { try await api.fleet() }
        if let now = fleet.value?.now { serverNow = now }
    }

    func refreshRuns() async {
        let previous = runs
        if case .idle = runs { runs = .loading }
        do {
            let list = try await api.runs()
            runs = .loaded(list.runs)
            serverNow = Date(timeIntervalSince1970: Double(list.now) / 1000)
        } catch {
            runs = fallback(from: previous, error)
        }
    }

    func refreshSpend() async {
        let previousBudgets = budgets
        if case .idle = budgets { budgets = .loading }
        if case .idle = ledger { ledger = .loading }
        if case .idle = credits { credits = .loading }
        do {
            budgets = .loaded(try await api.budgets().rows)
        } catch {
            budgets = fallback(from: previousBudgets, error)
        }
        ledger = await load(ledger) { try await api.ledger() }
        credits = await load(credits) { try await api.credits().view }
    }

    func refreshEntitlement() async {
        if case .idle = entitlement { entitlement = .loading }
        entitlement = await load(entitlement) { try await api.entitlement() }
    }

    func refreshSettings() async {
        if case .idle = settings { settings = .loading }
        settings = await load(settings) { try await api.syncedSettings().envelope }
    }

    // MARK: - Intents

    /// Starting a run is the one thing here that can spend money, so a refusal
    /// is returned to the caller rather than folded into a `Loadable` — the
    /// screen has a reason to render and a route out of it.
    func startRun(question: String, targetId: String, tier: RunTier,
                  skipInterview: Bool) async -> Result<WireRun, APIError> {
        do {
            switch try await api.startRun(question: question, targetId: targetId,
                                          tier: tier, skipInterview: skipInterview) {
            case let .started(run):
                await refreshRuns()
                return .success(run)
            case let .refused(_, message):
                // A refusal is not a failure of the app. It is the product
                // telling somebody a budget said no, before anything spent.
                return .failure(.refused(message))
            }
        } catch let error as APIError {
            return .failure(error)
        } catch {
            return .failure(.offline)
        }
    }

    func stopRun(id: String) async {
        _ = try? await api.stopRun(id: id)
        await refreshRuns()
    }

    /// The credential arrives here and goes straight into the Keychain. It is
    /// never held on this object, never logged, and never rendered.
    func pair(code: String, name: String) async -> String? {
        do {
            switch try await api.redeem(code: PairingCode.normalise(code), name: name, kind: .ios) {
            case let .paired(_, _, credential):
                try api.credentials.write(credential)
                isPaired = true
                await refreshAll()
                return nil
            case let .refused(_, message, _):
                return message
            }
        } catch let error as APIError {
            return error.message
        } catch {
            return APIError.offline.message
        }
    }

    func unpair() {
        api.credentials.clear()
        isPaired = false
        fleet = .idle
        runs = .idle
        budgets = .idle
        ledger = .idle
        credits = .idle
        entitlement = .idle
        settings = .idle
    }

    // MARK: - Derived

    /// The run the persistent status row shows, if any.
    ///
    /// The most recently started live run. A phone can only watch one at a time
    /// in 36pt of chrome, and picking the newest is the one choice that does not
    /// need explaining to the person looking at it.
    var liveRun: WireRun? {
        runs.value?
            .filter { $0.state.isLive }
            .max(by: { $0.startedAt < $1.startedAt })
    }

    /// Runs that produced a report. This is the Reports tab: `Run` already
    /// carries the AI title, the one-line summary and the slug, which is exactly
    /// the row the mock draws.
    var reports: [WireRun] {
        (runs.value ?? [])
            .filter { $0.reportSlug != nil }
            .sorted { ($0.finishedAt ?? $0.startedAt) > ($1.finishedAt ?? $1.startedAt) }
    }

    var isOffline: Bool {
        if case .offline = runs { return true }
        if case .offline = fleet { return true }
        return false
    }

    // MARK: - Push

    /// What this phone can be told, and why it cannot when it cannot.
    ///
    /// A `Loadable` would be the wrong type here: there is no loading state a
    /// surface should draw and no stale value worth keeping. Nil means it has
    /// not been attempted; every other value is an answer, including a refusal
    /// that names itself.
    @Published private(set) var push: PushRegistration?

    /// A push that arrived while the app was running, kept so a surface can say
    /// what happened rather than silently changing under the person.
    @Published private(set) var lastNotification: RemoteNotification?

    /// Register this device with `apps/api`, once the app is paired.
    ///
    /// Gated on being paired: registration needs a credential, and a phone that
    /// has not paired yet has none. Asking for notification permission before
    /// the person has connected anything is a prompt with no context, which is
    /// how a permission gets denied for ever.
    func registerForPush() async {
        guard isPaired, push == nil else { return }
        push = await registrar.register()
    }

    /// A push arrived. **Refresh; do not believe it.**
    ///
    /// The payload is a trigger. It says "there may be a question on run X" and
    /// the app then asks the server what the question is — because a push is
    /// attacker-reachable input in the same way a URL handed to the app by the
    /// system is, and rendering a prompt out of a notification would let whoever
    /// sent it write the question a person is answering.
    ///
    /// It does not navigate. A notification TAPPED is a navigation the person
    /// asked for and arrives as a deep link; a notification merely delivered
    /// must not move the screen out from under someone reading something else.
    func received(_ notification: RemoteNotification) async {
        lastNotification = notification
        switch notification {
        case .question, .runSettled:
            await refreshRuns()
        case .budget:
            await refreshSpend()
        }
    }

    // MARK: - Buying

    /// What the paywall is in the middle of, as the mock's frames.
    ///
    /// Every case except `.idle` is a state the iOS mock draws, and none of them
    /// is invented here. `.confirming` and `.unconfirmed` are the same situation
    /// seen twice — a purchase Apple took that has not been granted yet — split
    /// because the first is retrying and the second has stopped, and the words on
    /// screen differ.
    enum PurchaseState: Equatable {
        case idle
        /// Apple's sheet is up. The other plans dim; a second tap is a second
        /// purchase.
        case inFlight(PlanId)
        /// Ask to Buy, or SCA. Nothing is charged, and the Subscribe button is
        /// gone rather than disabled — the request has already been made.
        case deferred
        /// Money taken at Apple, grant not confirmed here, still trying.
        case confirming
        /// Money taken at Apple, grant not confirmed here, and we have stopped
        /// trying for now. Apple still holds it and still redelivers it.
        case unconfirmed
        /// Real, and another set of devices holds it. Signing in moves it.
        case heldElsewhere

        /// Whether the paywall draws its one filled red in this state.
        ///
        /// The accent budget is one filled proof-red per viewport
        /// (`IOSScreen.paywall.filledRedMoments`), and the purchase button owns
        /// it. Three states draw it and they draw the SAME button doing the same
        /// job under three labels — offering, working, and retrying — which is
        /// why the declared moment stays one rather than three. The states are
        /// mutually exclusive, so there is never a second red on screen.
        ///
        /// The three that draw none are the three where a second tap would be a
        /// second request against a decision already made, or where nothing is
        /// wrong and there is nothing to press.
        var showsProofButton: Bool {
            switch self {
            case .idle, .inFlight, .unconfirmed: return true
            case .deferred, .confirming, .heldElsewhere: return false
            }
        }

        /// The label on that button. The mock's words, not a paraphrase.
        var proofLabel: String {
            switch self {
            case .inFlight: return "Contacting the App Store…"
            case .unconfirmed: return "Try again"
            case .idle, .deferred, .confirming, .heldElsewhere: return "Subscribe"
            }
        }
    }

    @Published private(set) var purchaseState: PurchaseState = .idle

    /// Buy a plan.
    ///
    /// The order here is the whole security property, and it is deliberately not
    /// the obvious one:
    ///
    ///     purchase → JWS → server verifies and grants → THEN finish
    ///
    /// Nothing between those steps grants anything locally. `SignedTransaction`
    /// carries no readable plan or expiry, so there is no shortcut available even
    /// to a future caller who wanted one.
    func subscribe(_ plan: PlanId) async {
        guard case .idle = purchaseState else { return }
        purchaseState = .inFlight(plan)
        do {
            switch try await purchases.purchase(plan, accountToken: nil) {
            case let .purchased(transaction):
                await submit(transaction)
            case .cancelled:
                // A decision, not a failure. No error is shown, and the screen
                // goes back to the offer.
                purchaseState = .idle
            case .deferred:
                purchaseState = .deferred
            case .unknown:
                purchaseState = .idle
            }
        } catch {
            // The purchase itself failed at Apple, so there is no transaction and
            // nothing was charged. This is not the "held, not granted" case.
            purchaseState = .idle
        }
    }

    /// Re-submit what this Apple ID already owns.
    ///
    /// `sync()` prompts for the App Store password, which is why it happens only
    /// here, on an explicit tap, and never on launch.
    func restorePurchases() async {
        purchaseState = .confirming
        try? await purchases.sync()
        let owned = await purchases.currentEntitlements()
        for transaction in owned {
            await submit(transaction)
        }
        if owned.isEmpty {
            // Nothing to restore is an answer, not a failure. The screen returns
            // to whatever the server says the standing is.
            purchaseState = .idle
            await refreshEntitlement()
        }
    }

    /// Drain everything Apple is still redelivering, before the paywall renders.
    ///
    /// This is the recovery path for both of the failures that look identical
    /// from the outside — the network died mid-purchase, and the app was killed
    /// between the purchase and the grant. In each case the transaction was never
    /// finished, so Apple hands it back at launch and it is submitted again. The
    /// endpoint is idempotent, so a resubmission converges rather than
    /// double-granting.
    func drainUnfinished() async {
        let pending = await purchases.unfinished()
        guard !pending.isEmpty else { return }
        purchaseState = .confirming
        for transaction in pending {
            await submit(transaction)
        }
    }

    /// Everything Apple delivers for the lifetime of the process.
    ///
    /// The Ask-to-Buy approval a parent gives an hour later arrives here, which
    /// is what makes the deferred frame's promise true: the subscription starts
    /// by itself, and nobody has to keep the screen open. Renewals and purchases
    /// made on another device arrive the same way.
    ///
    /// Held on the store rather than started from a view's `.task`, because a
    /// view's task is cancelled when the view goes away — and the whole point of
    /// this listener is that it is still running when nobody is looking at the
    /// paywall. Idempotent: calling it twice does not open a second listener.
    func startWatchingTransactions() {
        guard transactionWatcher == nil else { return }
        transactionWatcher = Task { [weak self] in
            guard let updates = self?.purchases.updates() else { return }
            for await transaction in updates {
                await self?.submit(transaction)
            }
        }
    }

    private var transactionWatcher: Task<Void, Never>?

    /// Hand one transaction to the server and act on its answer.
    ///
    /// **`finish` is called only after the server has granted**, and that single
    /// ordering is what makes a purchase recoverable. If this throws, the
    /// transaction stays unfinished, Apple redelivers it at next launch, and
    /// `drainUnfinished` submits it again.
    private func submit(_ transaction: SignedTransaction) async {
        do {
            let redemption = try await api.redeemAppleTransaction(jws: transaction.jws)
            entitlement = .loaded(redemption.view)

            // Finished on both answers, including `heldElsewhere` — and that is
            // a decision rather than an oversight. A refused binding is a
            // DURABLE answer: the server has recorded the transaction, and
            // redelivering it would produce the same answer at every launch for
            // ever. What resolves it is signing in, not retrying. Leaving it
            // open would trade a screen that explains itself for a loop that
            // does not.
            await purchases.finish(transaction)
            purchaseState = redemption.heldElsewhere ? .heldElsewhere : .idle
        } catch {
            // Apple has the money and is holding it. Nothing is finished, so
            // nothing is lost.
            purchaseState = .unconfirmed
        }
    }

    // MARK: - Plumbing

    private func load<T>(_ current: Loadable<T>,
                         _ fetch: () async throws -> T) async -> Loadable<T> {
        do {
            return .loaded(try await fetch())
        } catch {
            return fallback(from: current, error)
        }
    }    /// Offline keeps whatever was already read, which is what makes the mock's
    /// "14 saved reports · Readable" true rather than aspirational. Every other
    /// failure discards it, because stale data presented as current is the
    /// dishonesty this app is built against.
    private func fallback<T>(from current: Loadable<T>, _ error: any Error) -> Loadable<T> {
        let apiError = (error as? APIError) ?? .offline
        switch apiError {
        case .offline:
            return .offline(stale: current.value)
        case .notPaired, .credentialRejected:
            isPaired = false
            return .failed(apiError)
        case .http, .malformed, .refused:
            return .failed(apiError)
        }
    }
}
