import Foundation
import AppCore
import DossierKit
import DossierRunners

/// The host, assembled so that a run on this Mac can actually be refused.
///
/// ## The knot this unties
///
/// `BudgetSpendAuthority` reads standings. The standings come from
/// `RunHost.standings`, which needs the engine and the ceilings. But the
/// authority is an argument to `RunDispatcher`, which is an argument to
/// `RunHost` — so the authority has to exist **before** the host it wants to
/// read. `RunHost.standings`' own doc comment names the arrangement: *"the
/// authority is constructed before the host, so it reads through this rather
/// than holding a reference to one."*
///
/// This is that indirection, in one place, with a name. The alternatives were
/// both worse: giving the dispatcher a mutable authority property makes the
/// money decision reassignable at runtime, and giving the authority its own
/// ledger makes a second opinion about spend.
///
/// The box holds a **weak** reference to the host. A strong one is a cycle —
/// host → dispatcher → authority → box → host — and this object outlives
/// nothing, so a leaked host would keep a run store and a file handle alive for
/// the life of the process. With no host yet (or a released one) the standings
/// are empty, which is the same "no ceilings, nothing refused" state a Mac with
/// no budgets is in.
public final class StandingsBox: @unchecked Sendable {
    private let lock = NSLock()
    private weak var host: RunHost?

    public init() {}

    public func bind(_ host: RunHost) {
        lock.withLock { self.host = host }
    }

    public func read() -> [ProviderStanding] {
        lock.withLock { host }?.standings() ?? []
    }
}

public extension RunHost {
    /// The host the app runs: ceilings from disk, and an authority that refuses
    /// against them.
    ///
    /// Before this existed `ShellStore` built `RunHost(dispatcher:
    /// RunDispatcher(engine: RunEngine()))` and took every default — which meant
    /// `UnbudgetedSpendAuthority`, the type whose entire job is to allow, and
    /// `budgetLimits` returning `[]`. The refuse-before-spend path was
    /// unreachable in the product.
    ///
    /// Everything else stays defaulted. This factory adds money and nothing
    /// else, so a caller that wants a different clock, machine or reporter passes
    /// one and gets the same budgeting.
    static func budgeted(
        engine: RunEngine = RunEngine(),
        store: BudgetLimitStore = BudgetLimitStore(),
        inbox: IntentInbox = IntentInbox(),
        availability: RunnerAvailabilityCache = RunnerAvailabilityCache(),
        clock: @escaping @Sendable () -> Date = { Date() },
        machine: @escaping @Sendable () -> StatusSnapshot.Machine = { .thisMac },
        fleet: @escaping @Sendable () -> StatusSnapshot.Fleet = { .empty },
        spendThisMonth: @escaping @Sendable () -> StatusSnapshot.Spend? = { nil },
        timeZone: TimeZone = .current,
        progress: RunProgressReporter? = RunProgressReporter.cloud(),
        pairing: PairingCoordinator? = nil,
        /// What performs a deposit or a revocation. Defaulted live, as `progress`
        /// is: before this the two vault intents were consumed and dropped, so
        /// pressing "Deposit this key" did nothing at all in the product.
        vault: VaultCoordinator? = VaultCoordinator.live()
    ) -> RunHost {
        let box = StandingsBox()
        let dispatcher = RunDispatcher(
            engine: engine,
            authority: BudgetSpendAuthority(standings: { box.read() }),
            clock: clock
        )
        let host = RunHost(
            dispatcher: dispatcher,
            inbox: inbox,
            availability: availability,
            clock: clock,
            machine: machine,
            fleet: fleet,
            spendThisMonth: spendThisMonth,
            // Read on every call rather than captured: a ceiling written by the
            // Settings sheet ninety seconds ago has to govern the next dispatch,
            // and a captured list would govern the one that existed at launch.
            budgetLimits: { store.limits() },
            budgetStore: store,
            timeZone: timeZone,
            progress: progress,
            pairing: pairing,
            vault: vault
        )
        box.bind(host)
        return host
    }
}
