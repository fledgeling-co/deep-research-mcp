import Foundation
import AppCore
import DossierKit
import DossierRunners

/// What the shell asked for, turned into what the engine does.
///
/// The shell records intent and never performs it; this is the other half of that
/// arrangement. It is the **only** consumer of `~/.dossier/intents/`, and that
/// matters: two consumers of one directory is a race over which of them deletes a
/// file first.
///
/// ## The switch is total, and it consumes what it does not own
///
/// Thirteen kinds exist and this host acts on five. Leaving the other eight in the
/// directory is not neutral — `IntentInbox.pending()` re-reads and re-decodes
/// every file on every tick, so an unconsumed intent is a cost paid twelve times a
/// minute for ever, and pressing "Set budget" a hundred times leaves a hundred
/// files nothing will ever remove.
///
/// So each unhandled kind is listed explicitly with its owning feature named, and
/// consumed. The switch being total is the guard: a `Kind` added later stops this
/// compiling rather than being dropped in silence. When those features grow hosts
/// they route through this one.
public final class IntentRouter: @unchecked Sendable {

    /// What happened to one intent. Returned rather than logged, so the suite can
    /// assert the decision instead of scraping output.
    public enum Outcome: Equatable, Sendable {
        case startedRun(String)
        /// The payload could not become a request. Nothing was created, so there
        /// is no run to journal this against — see `RunHost.TickReport`.
        case refusedRun(String)
        case cancelledRun(String)
        /// "Stop the run" has no answer when three are live, and guessing is how
        /// somebody loses the wrong hour of work.
        case stopWasAmbiguous(liveRuns: Int)
        case stopHadNothingToStop
        /// The person opened the app. Liveness only.
        case noted
        /// A ceiling was written, or removed. Two cases rather than one with a
        /// flag: "you set a budget" and "you removed your budget" are different
        /// facts, and a caller that had to inspect a number to tell them apart
        /// would be reconstructing something the router already knew.
        case budgetSet(provider: String, limitCents: Int)
        case budgetCleared(provider: String)
        /// The payload could not become a ceiling, or could not be written.
        /// Nothing changed, and the sentence says so — see `RunHost.TickReport`.
        case refusedBudget(String)
        /// Consumed here, owned elsewhere.
        case ownedElsewhere(Intent.Kind)
        /// This Mac has begun pairing itself. **Carries no credential and has no case
        /// in this enum that could** — these values reach `RunHost.TickReport`, which
        /// is a diagnostic surface, so a credential-carrying case would leak by
        /// construction rather than by mistake.
        case pairingStarted
        /// Nothing was attempted. The sentence is the one the panel renders.
        case refusedPairing(String)
        /// Already paired, or already pairing. Two cases rather than one, because
        /// "this Mac is in a fleet" and "the pairing you asked for is running" are
        /// different facts and the surface says different things about them.
        case alreadyPaired
        case alreadyPairing
        /// A vault call is on its way. **Carries a provider id and nothing else** —
        /// these values reach `RunHost.TickReport`, a diagnostic surface, and the
        /// two secrets on this path (the device credential and the provider key)
        /// have no case, parameter or payload key here they could occupy.
        case vaultRequested(kind: VaultRequest, provider: String)
        /// Nothing was sent. The sentence is the one the attention list renders.
        case refusedVault(String)
    }

    public struct Routing: Equatable, Sendable {
        public let outcome: Outcome
        public let actions: [EngineAction]
    }

    private let dispatcher: RunDispatcher
    private let machine: @Sendable () -> StatusSnapshot.Machine
    /// Where a ceiling goes. Optional because most callers of this type — every
    /// dispatcher test in the suite — have no opinion about money, and because
    /// a router with no store must still consume the intent rather than leaving
    /// it in the directory to be re-read twelve times a minute for ever.
    private let budgets: BudgetLimitStore?
    /// What pairs this Mac. Optional for the same reason `budgets` is: most callers of
    /// this type have no opinion about pairing, and a router without one must still
    /// **consume** the intent rather than leave it to be re-read twelve times a minute
    /// for ever.
    private let pairing: PairingCoordinator?
    /// What performs a deposit or a revocation. Optional for the reason `budgets`
    /// and `pairing` are, and consuming the intent without one is the same rule:
    /// an unconsumed intent is re-read twelve times a minute for ever.
    private let vault: VaultCoordinator?

    public init(
        dispatcher: RunDispatcher,
        machine: @escaping @Sendable () -> StatusSnapshot.Machine,
        budgets: BudgetLimitStore? = nil,
        pairing: PairingCoordinator? = nil,
        vault: VaultCoordinator? = nil
    ) {
        self.dispatcher = dispatcher
        self.machine = machine
        self.budgets = budgets
        self.pairing = pairing
        self.vault = vault
    }

    public func route(_ intent: Intent) -> Routing {
        switch intent.kind {
        case .startResearch:
            return start(intent)

        case .stopRun:
            return stop(intent)

        case .shellDidActivate:
            // The writer's liveness signal, and nothing more. Journalling it would
            // put "somebody opened a window" in a run's durable history.
            return Routing(outcome: .noted, actions: [])

        case .setBudget:
            return setBudget(intent)

        case .pairThisMac:
            return pairThisMac()

        case .depositKey:
            return vaultRequest(.deposit, intent)

        case .revokeKey:
            return vaultRequest(.revoke, intent)

        // Consumed, unhandled, owner named. Each of these is a real request that
        // this host has no code to honour, and the honest arrangement is that the
        // feature which owns the answer grows a route here rather than a second
        // consumer of this directory.
        case .renameDevice:            return unowned(.renameDevice)            // DOS-pairing
        case .providerKeyChanged:      return unowned(.providerKeyChanged)      // DOS-keys-budgets
        case .loadOlderTransactions:   return unowned(.loadOlderTransactions)   // DOS-ledger
        case .startTopUp:              return unowned(.startTopUp)              // DOS-credits
        case .seePlans:                return unowned(.seePlans)                // DOS-auth-billing
        // Not an unbuilt host half — the Mac holds a device credential and has no
        // account session, and `spec-DOS-fleet-account-link` §8 is explicit that
        // inventing one would contradict "an account is an upgrade, not a
        // precondition". `fleetSchema` carries no link field either, so no
        // device-authenticated route reports or sets one. `DOS-fleet-link-surface`
        // owns what this row should become.
        case .attachFleet:             return unowned(.attachFleet)             // DOS-fleet-link-surface
        }
    }

    private func unowned(_ kind: Intent.Kind) -> Routing {
        Routing(outcome: .ownedElsewhere(kind), actions: [])
    }

    // MARK: - Pairing

    /// The first kind that routes to real work rather than to `ownedElsewhere`, which
    /// is the point of the whole item: three shipped features have been switched off
    /// behind a Mac that could issue a code and never redeem one.
    ///
    /// Nothing is journalled. Pairing is not a run event, and putting "this Mac joined
    /// a fleet" into a run's durable history would attribute a machine-level change to
    /// whichever run happened to be open.
    private func pairThisMac() -> Routing {
        guard let pairing else { return unowned(.pairThisMac) }
        switch pairing.start() {
        case .started:       return Routing(outcome: .pairingStarted, actions: [])
        case .alreadyPaired: return Routing(outcome: .alreadyPaired, actions: [])
        case .alreadyPairing: return Routing(outcome: .alreadyPairing, actions: [])
        case let .refused(sentence): return Routing(outcome: .refusedPairing(sentence), actions: [])
        }
    }

    // MARK: - Vault

    /// The two kinds that stopped being dormant.
    ///
    /// Nothing is journalled, for `pairThisMac`'s reason: depositing a key is a
    /// machine-level change, and putting it into a run's durable history would
    /// attribute it to whichever run happened to be open.
    ///
    /// The payload carries a provider id and, on a deposit, the disclosure
    /// version the sheet rendered. It cannot carry the key — `VaultDepositTests`
    /// asserts that over the complete payload vocabulary and re-reads the file
    /// off disk — and it does not need to, because the key never travels: it is
    /// in the Keychain before the sheet opens and the coordinator reads it there.
    private func vaultRequest(_ kind: VaultRequest, _ intent: Intent) -> Routing {
        guard let vault else {
            return unowned(kind == .deposit ? .depositKey : .revokeKey)
        }
        guard let provider = intent.payload[IntentPayload.provider], !provider.isEmpty else {
            return Routing(
                outcome: .refusedVault("That request did not name a provider, so nothing was sent."),
                actions: []
            )
        }

        let outcome = kind == .deposit
            ? vault.deposit(provider: provider)
            : vault.revoke(provider: provider)

        switch outcome {
        case .started:
            return Routing(outcome: .vaultRequested(kind: kind, provider: provider), actions: [])
        case let .refused(sentence):
            return Routing(outcome: .refusedVault(sentence), actions: [])
        }
    }

    // MARK: - Budgets

    /// The ceiling this Mac refuses against, written from what the person typed.
    ///
    /// This route is the whole reason a run on this Mac can be refused for money
    /// at all. `RunHost.budgetLimits` defaulted to `{ [] }` and nothing supplied
    /// one, so `BudgetGuard` had nothing to decide against and every dispatch was
    /// allowed however much had been spent.
    ///
    /// Nothing is journalled. A ceiling is not a run event — putting "somebody
    /// changed a budget" into a run's durable history would attribute a settings
    /// change to whichever run happened to be open.
    private func setBudget(_ intent: Intent) -> Routing {
        switch BudgetLimitRequest.parse(intent.payload) {
        case let .failure(refusal):
            return Routing(outcome: .refusedBudget(refusal.message), actions: [])

        case let .success(request):
            guard let budgets else {
                // No store on this host. The intent is still consumed — an
                // unconsumed one is re-read on every tick for ever — and the
                // outcome names its owner rather than claiming a ceiling landed.
                return unowned(.setBudget)
            }
            do {
                try budgets.apply(request)
            } catch {
                return Routing(
                    outcome: .refusedBudget(
                        "That budget could not be saved: \(error). Nothing was changed."
                    ),
                    actions: []
                )
            }
            let outcome: Outcome = request.limitCents > 0
                ? .budgetSet(provider: request.provider.rawValue, limitCents: request.limitCents)
                : .budgetCleared(provider: request.provider.rawValue)
            return Routing(outcome: outcome, actions: [])
        }
    }

    // MARK: - Start

    private func start(_ intent: Intent) -> Routing {
        switch StartRequestFactory.make(
            from: intent.payload, intentId: intent.id, machine: machine()
        ) {
        case let .failure(refusal):
            return Routing(outcome: .refusedRun(refusal.message), actions: [])

        case let .success(request):
            // `RunEngine.start` is idempotent on the intent id — the run id is
            // derived from it — so a replayed intent resolves to a run that
            // already exists and returns no dispatches. That is what makes
            // "consume after the journal append" safe: the worst a crash in the
            // gap can do is replay something that does nothing.
            let started = dispatcher.withEngine { $0.start(request) }
            return Routing(
                outcome: .startedRun(started.runId),
                actions: dispatcher.perform(started.actions)
            )
        }
    }

    // MARK: - Stop

    private func stop(_ intent: Intent) -> Routing {
        if let runId = intent.payload[IntentPayload.runId], !runId.isEmpty {
            // `RunDispatcher.cancel`, never `RunEngine.cancel`: the process groups
            // are terminated first, so a stopped run's children stop spending.
            return Routing(outcome: .cancelledRun(runId), actions: dispatcher.cancel(runId: runId))
        }

        // The menu's ⌘. carries no run. Unfinished rather than "live" so a run
        // waiting on a clarifying question or parked behind a rate limit still
        // counts — those are runs a person would expect ⌘. to stop.
        let unfinished = dispatcher.withEngine { engine in
            engine.allRecords.filter { $0.finishedAt == nil }.map(\.id)
        }
        switch unfinished.count {
        case 0:
            return Routing(outcome: .stopHadNothingToStop, actions: [])
        case 1:
            let runId = unfinished[0]
            return Routing(outcome: .cancelledRun(runId), actions: dispatcher.cancel(runId: runId))
        default:
            return Routing(outcome: .stopWasAmbiguous(liveRuns: unfinished.count), actions: [])
        }
    }
}
