import Foundation
import AppCore
import DossierKit
import DossierRunners

/// The process that advances the product.
///
/// Twenty-one items were merged before this existed, and none of them could be
/// told to run research. `RunEngine.tick()` is a pure function over time and
/// nothing advanced it: a retry scheduled for T+30s never fired, a stall window
/// never closed, a parked member never resumed, and `status.json` — whose only
/// writer is `RunEngine.publish` — was never written at all.
///
/// ## It owns no timer
///
/// `tick(now:)` and nothing else. `HostTicker` is the only piece that knows about
/// wall-clock scheduling and `AppMain` is the only piece that knows about
/// `RunLoop`, so the brief's open question — app process or launchd agent — stays
/// open in code as well as in prose: a launchd agent keeps this file verbatim.
///
/// It also keeps the engine what it is. Every decision below is derived from
/// records and a supplied `now`, so a tick that never runs delays work and cannot
/// corrupt it, and a tick that runs twice does nothing the first did not.
/// `RunStoreTests` still runs with no host, no timer and no subprocess.
///
/// ## Order within a tick, and why it is that order
///
/// 1. **Drain intents.** A `startResearch` that arrived 4.9 seconds ago should
///    dispatch on this tick, not the next one.
/// 2. **Advance the engine** through `RunDispatcher.tick`, which detects a sleep
///    first (so a Mac that slept for eight hours does not wake and settle every
///    live run `stalled`), then ticks, then performs.
/// 3. **Report forward progress** to the fleet, if this Mac can. After the
///    engine advanced, so what the phone hears is the state this tick produced;
///    before the publish, because the publish can fail and a status file that
///    could not be written is no reason for a phone to hear nothing.
/// 4. **Publish.** Last, so the file describes the state after this tick's work
///    rather than the state before it.
public final class RunHost: @unchecked Sendable {

    /// What one turn did. Returned rather than logged: a refusal that only exists
    /// in a log is a refusal nobody can assert on.
    public struct TickReport: Equatable, Sendable {
        public var consumed: Int = 0
        public var outcomes: [IntentRouter.Outcome] = []
        public var actions: [EngineAction] = []
        /// Set when the status file could not be written. The tick still did its
        /// work; the shell simply cannot see it yet.
        public var publishError: String?

        /// How many progress reports left this Mac on this tick.
        public var progressReportsSent: Int = 0
        /// Why reports were withheld — no credential, no endpoint, the route's
        /// ceiling. Distinct from an error: nothing went wrong.
        public var progressReportsSuppressed: [String] = []
        /// Reports that went out and came back badly.
        ///
        /// The other half of the reporter's answer: `progressReportsSuppressed`
        /// is what was never sent, this is what was sent and rejected. Reaches
        /// the attention list as a `.delivery` row — a distinct kind, because the
        /// run itself is fine and a suppression's "nothing went wrong" is the
        /// opposite claim.
        public var progressReportErrors: [String] = []

        /// The refusals a person would want to see.
        ///
        /// Three producers now: a start whose payload could not become a request,
        /// a budget whose payload could not become a ceiling, and a vault call
        /// that was never sent. All three are things somebody asked for and did
        /// not get, and all were discarded by the only caller of this type until
        /// `HostNotices` gave them a home.
        ///
        /// A vault failure that happens **after** the request left has no outcome
        /// to appear in — it arrives on the transport's queue, long after this
        /// tick returned — and reaches the same list through
        /// `VaultCoordinator.drainNotices`.
        public var refusals: [String] {
            outcomes.compactMap {
                switch $0 {
                case let .refusedRun(message): return message
                case let .refusedBudget(message): return message
                case let .refusedVault(message): return message
                default: return nil
                }
            }
        }
    }

    private let dispatcher: RunDispatcher
    private let inbox: IntentInbox
    private let router: IntentRouter
    private let availability: RunnerAvailabilityCache
    private let clock: @Sendable () -> Date

    private let machine: @Sendable () -> StatusSnapshot.Machine
    private let budgets: @Sendable () -> [StatusSnapshot.Budget]
    private let fleet: @Sendable () -> StatusSnapshot.Fleet
    private let spendThisMonth: @Sendable () -> StatusSnapshot.Spend?
    private let budgetLimits: @Sendable () -> [BudgetLimit]
    private let timeZone: TimeZone

    /// How this Mac tells the fleet a member advanced.
    ///
    /// It lives here rather than in the shell because `ShellStore` reads
    /// `status.json` and writes intents and can do nothing else — that rule is
    /// what makes a wedged UI unable to damage a run in flight, and its whole
    /// value is that it has no exceptions. It lives here rather than in
    /// `RunEngine` because the engine returns actions and never performs them,
    /// which is what lets the recovery loop be asserted with no subprocess, no
    /// network and no clock.
    private let progress: RunProgressReporter?

    /// What performs a deposit or a revocation, and holds the board this Mac last
    /// read. Here rather than in the shell for `progress`' reason: `ShellStore`
    /// reads `status.json` and writes intents and can do nothing else.
    private let vault: VaultCoordinator?

    /// What this host has to tell somebody. Refusals latch, suppressions do not
    /// — `HostNotices` carries the argument for the two lifetimes.
    private let notices = HostNotices()

    /// Budgets, the fleet and the month's spend are **supplied**, not computed.
    ///
    /// `StatusWriter` already passes them straight through so that this half of
    /// the system cannot form a second opinion about money, and the same rule
    /// applies to whoever fills them.
    ///
    /// `budgetLimits` is the one addition, and it keeps that rule rather than
    /// bending it: a **ceiling** is still supplied by whoever owns it, and this
    /// host only says what has been **spent** against one. The spend is derived
    /// from the run journals by `SpendLedger` — the engine already owns them, so
    /// there is no second store of money to keep in step.
    ///
    /// `budgets` remains for a caller that composes its own rows; when it returns
    /// nothing, the rows come from the ledger.
    ///
    /// **`budgetLimits` now has a producer.** It defaulted to `{ [] }` and
    /// nothing in the product ever filled it, so no run could be refused for
    /// money anywhere outside the suite. `RunHost.budgeted` wires
    /// `BudgetLimitStore` into both this closure and the dispatcher's authority;
    /// the default here stays empty, because a host built without one is a host
    /// with no ceilings and that is still the honest arrangement.
    public init(
        dispatcher: RunDispatcher,
        inbox: IntentInbox = IntentInbox(),
        availability: RunnerAvailabilityCache = RunnerAvailabilityCache(),
        clock: @escaping @Sendable () -> Date = { Date() },
        machine: @escaping @Sendable () -> StatusSnapshot.Machine = { .thisMac },
        budgets: @escaping @Sendable () -> [StatusSnapshot.Budget] = { [] },
        fleet: @escaping @Sendable () -> StatusSnapshot.Fleet = { .empty },
        spendThisMonth: @escaping @Sendable () -> StatusSnapshot.Spend? = { nil },
        budgetLimits: @escaping @Sendable () -> [BudgetLimit] = { [] },
        budgetStore: BudgetLimitStore? = nil,
        timeZone: TimeZone = .current,
        progress: RunProgressReporter? = RunProgressReporter.cloud(),
        /// What pairs this Mac. Nil in a suite that has no opinion about pairing —
        /// the router still CONSUMES the intent in that case, per its own rule.
        pairing: PairingCoordinator? = nil,
        /// What performs the vault calls. Nil in a suite with no opinion about
        /// the vault — the router still CONSUMES the intent in that case.
        vault: VaultCoordinator? = nil
    ) {
        self.dispatcher = dispatcher
        self.inbox = inbox
        self.availability = availability
        self.clock = clock
        self.machine = machine
        self.budgets = budgets
        self.fleet = fleet
        self.spendThisMonth = spendThisMonth
        self.budgetLimits = budgetLimits
        self.timeZone = timeZone
        self.progress = progress
        self.vault = vault
        self.router = IntentRouter(
            dispatcher: dispatcher,
            machine: machine,
            budgets: budgetStore,
            pairing: pairing,
            vault: vault
        )
    }

    /// The standings this Mac would decide a spend against, right now.
    ///
    /// Exposed so the caller that builds the dispatcher can hand
    /// `BudgetSpendAuthority` a closure over it — the authority is constructed
    /// before the host, so it reads through this rather than holding a reference
    /// to one.
    public func standings(now: Date? = nil) -> [ProviderStanding] {
        let at = now ?? clock()
        return dispatcher.withEngine { engine in
            SpendLedger.standings(
                records: engine.allRecords,
                limits: budgetLimits(),
                now: at,
                timeZone: timeZone
            )
        }
    }

    // MARK: - Starting

    /// Rebuilds every run from disk and publishes once, before any tick.
    ///
    /// Publishing immediately matters more than it looks: until something writes
    /// `status.json` the shell shows its never-written empty state, so a Mac that
    /// relaunches with three runs in flight would show nothing at all for five
    /// seconds. The integrity map is returned rather than discarded so a caller
    /// can say a journal was truncated out loud rather than presenting a partial
    /// run as a whole one.
    @discardableResult
    public func start() -> [String: JournalIntegrity] {
        let integrity = dispatcher.withEngine { $0.recover() }
        publish()
        return integrity
    }

    // MARK: - One turn

    @discardableResult
    public func tick(now: Date? = nil) -> TickReport {
        let at = now ?? clock()
        var report = TickReport()

        for pending in inbox.pending() {
            let routing = router.route(pending.intent)
            report.outcomes.append(routing.outcome)
            report.actions += routing.actions
            // AFTER the routing, never before. A crash in the gap replays an
            // intent whose effect is idempotent — `RunEngine.start` derives the
            // run id from the intent id — so the durable marker lands first and
            // the delete is a tidy-up whose failure costs nothing (CP §6.14).
            inbox.consume(pending)
            report.consumed += 1
        }

        report.actions += dispatcher.tick(now: at)

        // Best-effort, and structurally so: `report(records:now:)` hands each
        // report to a transport that resumes a task and returns, so a dead
        // network is a quiet Live Activity rather than a slow tick. There is no
        // error channel back into the run — what came back badly is counted here
        // and the runs carry on regardless.
        if let progress {
            let summary = progress.report(records: dispatcher.withEngine { $0.allRecords }, now: at)
            report.progressReportsSent = summary.sent
            report.progressReportsSuppressed = summary.suppressed
            report.progressReportErrors = summary.errors
        }

        // Both halves reach a person for the first time here. `refusals` and
        // `progressReportsSuppressed` have been computed on every tick since each
        // was written and discarded by the only caller of this method.
        // Best-effort and unawaited, exactly as the progress report above is: it
        // resumes a task and returns, so a dead network is a stale board rather
        // than a slow tick. What came back from the LAST read is what publishes
        // now; a read that has not answered yet simply is not in this snapshot.
        vault?.refresh()

        report.publishError = publish(
            now: at,
            notices: notices.rows(
                refusals: report.refusals + (vault?.drainNotices() ?? []),
                deliveryErrors: report.progressReportErrors,
                suppressed: report.progressReportsSuppressed
            )
        )
        return report
    }

    // MARK: - Publishing

    @discardableResult
    private func publish(
        now: Date? = nil,
        notices: [StatusSnapshot.Attention] = []
    ) -> String? {
        let at = now ?? clock()
        do {
            try dispatcher.withEngine { engine in
                // Supplied rows win. Where none are supplied, the rows are the
                // ledger's — spend derived from the journals against whatever
                // ceilings were handed in — so the budget a person reads is
                // debited by the runs this Mac actually dispatched. Before this
                // feature the figure had no producer at all, and a budget that is
                // never debited refuses nothing.
                let supplied = budgets()
                let rows = supplied.isEmpty
                    ? SpendLedger.budgets(
                        records: engine.allRecords,
                        limits: budgetLimits(),
                        now: at,
                        timeZone: timeZone
                    )
                    : supplied

                try engine.publish(
                    machine: machine(),
                    budgets: rows,
                    fleet: fleet(),
                    spendThisMonth: spendThisMonth(),
                    vault: vault?.latest ?? .unreported,
                    runners: availability.options(now: at),
                    notices: notices
                )
            }
            return nil
        } catch {
            // A status file that cannot be written is a shell that goes stale, and
            // `StatusSnapshot.freshness` already makes that visible within thirty
            // seconds. It is not a reason to stop advancing runs — the work is in
            // the journal, and the journal is what survives.
            return "Could not write the status file: \(error)"
        }
    }
}

public extension StatusSnapshot.Machine {
    /// This Mac, named as the person named it in System Settings.
    ///
    /// The id is deliberately empty until `DOS-pairing`'s device identity is wired
    /// through: an invented id would be a second device identity, which is the
    /// duplicate-table failure the orchestrator arbitrated once already. An empty
    /// `originDeviceId` says "this Mac, unregistered", which is what is true.
    static var thisMac: StatusSnapshot.Machine {
        StatusSnapshot.Machine(
            id: "",
            name: Host.current().localizedName ?? StatusSnapshot.Machine.unknown.name,
            keyed: false
        )
    }
}
