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

    init(api: DossierAPI) {
        self.api = api
        self.isPaired = api.isPaired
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

    // MARK: - Plumbing

    private func load<T>(_ current: Loadable<T>,
                         _ fetch: () async throws -> T) async -> Loadable<T> {
        do {
            return .loaded(try await fetch())
        } catch {
            return fallback(from: current, error)
        }
    }

    /// Offline keeps whatever was already read, which is what makes the mock's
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
