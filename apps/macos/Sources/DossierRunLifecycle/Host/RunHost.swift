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
/// 3. **Publish.** Last, so the file describes the state after this tick's work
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

        /// The refusals a person would want to see. Nothing surfaces them yet —
        /// the composer validates before writing, so a refusal here means a stale
        /// or hand-written intent. Named in the spec's deferred children rather
        /// than swallowed silently.
        public var refusals: [String] {
            outcomes.compactMap {
                if case let .refusedRun(message) = $0 { return message }
                return nil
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

    /// Budgets, the fleet and the month's spend are **supplied**, not computed.
    ///
    /// `StatusWriter` already passes them straight through so that this half of
    /// the system cannot form a second opinion about money, and the same rule
    /// applies to whoever fills them. Nothing produces budgets on this Mac yet, so
    /// the default is empty — which publishes a file that carries none. That is
    /// true, where publishing a remembered number would be stale.
    public init(
        dispatcher: RunDispatcher,
        inbox: IntentInbox = IntentInbox(),
        availability: RunnerAvailabilityCache = RunnerAvailabilityCache(),
        clock: @escaping @Sendable () -> Date = { Date() },
        machine: @escaping @Sendable () -> StatusSnapshot.Machine = { .thisMac },
        budgets: @escaping @Sendable () -> [StatusSnapshot.Budget] = { [] },
        fleet: @escaping @Sendable () -> StatusSnapshot.Fleet = { .empty },
        spendThisMonth: @escaping @Sendable () -> StatusSnapshot.Spend? = { nil }
    ) {
        self.dispatcher = dispatcher
        self.inbox = inbox
        self.availability = availability
        self.clock = clock
        self.machine = machine
        self.budgets = budgets
        self.fleet = fleet
        self.spendThisMonth = spendThisMonth
        self.router = IntentRouter(dispatcher: dispatcher, machine: machine)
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
        report.publishError = publish(now: at)
        return report
    }

    // MARK: - Publishing

    @discardableResult
    private func publish(now: Date? = nil) -> String? {
        let at = now ?? clock()
        do {
            try dispatcher.withEngine { engine in
                try engine.publish(
                    machine: machine(),
                    budgets: budgets(),
                    fleet: fleet(),
                    spendThisMonth: spendThisMonth(),
                    runners: availability.options(now: at)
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
