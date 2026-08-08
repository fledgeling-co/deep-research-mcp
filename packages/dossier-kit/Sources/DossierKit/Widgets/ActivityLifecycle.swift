import Foundation

/// When a Live Activity starts, updates, and — the part that matters — **ends**.
///
/// The failure this file exists to prevent is a Live Activity still showing
/// "running" an hour after the run died. That failure has a mechanism worth
/// stating, because the mechanism dictates the design: a Live Activity is
/// updated by *someone sending it an update*. If the writer dies — the Mac
/// sleeps, the CLI is killed, the network drops — nothing sends the terminal
/// update, and the Activity is frozen on its last frame for as long as the
/// system will keep it.
///
/// **An Activity whose only exit is an update it may never receive is already
/// broken.** So there are two independent grounds for ending one, and the second
/// needs no cooperation from a writer that may be dead:
///
/// 1. The run settled — `done`, `failed`, `cancelled`, or a budget refusal.
/// 2. A watchdog fired, measured on the *reader's* clock against the snapshot's
///    own `updatedAt` and the run's own `startedAt`.
///
/// `directive(for:now:)` is a pure function of a snapshot and a clock. No input
/// produces `.update` for a run that has breached either deadline, and that is
/// asserted directly rather than left as a property of the call sites.
public enum ActivityLifecycle {

    // MARK: - The deadlines

    /// How old a snapshot may be before a surface **states** that its data is
    /// old. Matched deliberately to `StatusSnapshot.freshnessWindow`: six missed
    /// writes at lifeline's five-second cadence. Crossing it changes what the
    /// widget says; it ends nothing.
    public static let staleWindow: TimeInterval = 30

    /// How long a nominally-live run may go without the snapshot being rewritten
    /// before the Activity ends as stalled. Sixty missed writes — a writer that
    /// has gone quiet this long while still claiming a live run is not slow, it
    /// is gone. This is the deadline that catches the sleeping Mac.
    public static let stallDeadline: TimeInterval = 5 * 60

    /// How long a run may be live at all. The product's own ceiling is a
    /// 60-minute run; this is that plus 50% headroom.
    ///
    /// It exists for the case `stallDeadline` structurally cannot see: a writer
    /// that is alive and keeps rewriting the snapshot while the run underneath
    /// it is wedged. Fresh data about a dead run passes every freshness check,
    /// so this deadline is measured against the run's elapsed time instead.
    public static let absoluteCeiling: TimeInterval = 90 * 60

    /// How long an ended Activity stays on screen. Long enough that a user who
    /// glances at a phone shortly after a run lands still sees the outcome,
    /// bounded so that no ended Activity can linger. ActivityKit's own default
    /// is four hours, which is the stuck-Activity failure with system approval.
    public static let settledLinger: TimeInterval = 15 * 60

    // MARK: - Phase

    /// Why an Activity ended. Two of these are not contract run states, and that
    /// is deliberate — see each case.
    public enum Settlement: String, Sendable, Equatable {
        case done
        case failed
        /// The user pressed stop. They already know, so this one dismisses at once.
        case cancelled
        /// **Derived, never decoded.** The watchdog's verdict. The contract has
        /// no `stalled` state because the writer that would have to set it is
        /// exactly the thing that has stopped.
        case stalled
        /// **Caller-supplied, never decoded.** A refusal happens before any run
        /// exists in the snapshot: `BudgetGuard.decide` returns `.refused` and
        /// nothing is started. Reached through `directiveForBudgetRefusal`.
        case refusedForBudget

        /// The mock's own wording for each ending, in its own register — what
        /// happened and, where money is involved, what it cost.
        public var headline: String {
            switch self {
            case .done: return "Report ready"
            case .failed: return "Run failed"
            case .cancelled: return "Stopped"
            case .stalled: return "Stopped"
            case .refusedForBudget: return "Refused"
            }
        }
    }

    public enum RunPhase: Sendable, Equatable {
        /// `running` or `retrying`, inside both deadlines.
        case live
        /// `paused`. Not settled — it can resume — so the Activity holds. Both
        /// watchdogs still apply, so a pause that is really a death still ends.
        case held
        case settled(Settlement)
    }

    /// How quickly an ended Activity leaves the screen.
    public enum DismissalPolicy: Sendable, Equatable {
        case immediate
        case after(TimeInterval)
    }

    /// What the host should do with the Activity, right now.
    public enum ActivityDirective: Sendable, Equatable {
        /// No live run and no Activity is warranted.
        case none
        /// Begin one. Carries the run it is for.
        case start(runId: String)
        case update(runId: String)
        case end(runId: String, settlement: Settlement, dismissal: DismissalPolicy)

        public var runId: String? {
            switch self {
            case .none: return nil
            case let .start(id), let .update(id): return id
            case let .end(id, _, _): return id
            }
        }

        /// Every directive that is not `.end` claims the run is still going.
        /// The stuck-Activity tests assert this is false past a deadline.
        public var assertsStillRunning: Bool {
            switch self {
            case .start, .update: return true
            case .none, .end: return false
            }
        }
    }

    // MARK: - The decision

    /// The phase of a run, on the reader's clock.
    ///
    /// `snapshotAge` is separate from the run's elapsed time and they catch
    /// different deaths: the first catches a writer that stopped, the second a
    /// run that stopped while its writer kept talking.
    public static func phase(
        of run: WidgetSnapshot.Run,
        snapshotUpdatedAtMillis: Int,
        now: Date
    ) -> RunPhase {
        switch run.state {
        case .done: return .settled(.done)
        case .failed: return .settled(.failed)
        case .cancelled: return .settled(.cancelled)
        case .running, .retrying, .paused:
            break
        }

        // Watchdog 1 — the writer stopped talking about a run it says is live.
        //
        // A snapshot that has never been written (`updatedAt == 0`) is not
        // stalled: there is no writer to have died, and there is no old number
        // to mislabel. That case never produces a run in the first place, but
        // guarding it here keeps the deadline honest rather than treating the
        // epoch as an infinitely old write.
        if snapshotUpdatedAtMillis > 0 {
            let written = Date(timeIntervalSince1970: Double(snapshotUpdatedAtMillis) / 1000)
            let age = now.timeIntervalSince(written)
            // A snapshot from the future is clock skew, not staleness.
            if age > stallDeadline { return .settled(.stalled) }
        }

        // Watchdog 2 — the run has been live longer than any run can be.
        if now.timeIntervalSince(run.startedAt) > absoluteCeiling {
            return .settled(.stalled)
        }

        return run.state == .paused ? .held : .live
    }

    /// How long an ended Activity lingers, by why it ended.
    ///
    /// Only a user cancel dismisses at once, because the user is the one who did
    /// it and does not need to be told. Every other ending — including a stall —
    /// stays briefly, because the mock draws each of them as a card the user
    /// reads afterwards: "Stalled after 4m 12s — $0.90 committed is not
    /// refunded" is the whole point of the ending being visible.
    public static func dismissal(for settlement: Settlement) -> DismissalPolicy {
        settlement == .cancelled ? .immediate : .after(settledLinger)
    }

    /// The whole decision, from a snapshot and a clock.
    ///
    /// `activeActivityRunId` is the run the host currently has an Activity for,
    /// or nil. It is what turns "there is a live run" into `.start` versus
    /// `.update`, and what lets a run that has vanished from the snapshot
    /// entirely still be ended rather than orphaned.
    public static func directive(
        for snapshot: WidgetSnapshot,
        activeActivityRunId: String? = nil,
        now: Date
    ) -> ActivityDirective {
        // A run the host is showing that is no longer in the snapshot at all is
        // the orphan case: the writer was replaced, the file was rewritten, the
        // run was pruned. It ends as stalled, because from the reader's side
        // that is indistinguishable from the writer dying — and leaving it is
        // precisely the failure this file exists to prevent.
        if let activeId = activeActivityRunId,
           !snapshot.runs.contains(where: { $0.id == activeId }) {
            return .end(runId: activeId, settlement: .stalled, dismissal: dismissal(for: .stalled))
        }

        // The run the host is already showing wins over a newer one: swapping an
        // Activity's subject mid-run would silently abandon the first.
        let subject: WidgetSnapshot.Run?
        if let activeId = activeActivityRunId {
            subject = snapshot.runs.first { $0.id == activeId }
        } else {
            subject = snapshot.liveRun
        }

        guard let run = subject else { return .none }

        switch phase(of: run, snapshotUpdatedAtMillis: snapshot.updatedAtMillis, now: now) {
        case .settled(let settlement):
            // Nothing to end if nothing was started. A run that had already
            // settled before the host ever saw it needs no Activity at all.
            guard activeActivityRunId != nil else { return .none }
            return .end(runId: run.id, settlement: settlement, dismissal: dismissal(for: settlement))
        case .live, .held:
            return activeActivityRunId == nil ? .start(runId: run.id) : .update(runId: run.id)
        }
    }

    /// The refusal path, which no snapshot can express.
    ///
    /// A budget refusal happens *before* a run exists: `BudgetGuard.decide`
    /// returns `.refused`, nothing is dispatched, nothing is charged. If an
    /// Activity was started optimistically at dispatch it must still end, and
    /// this is the only way it can — there will never be a snapshot row for a
    /// run that was never allowed to start.
    public static func directiveForBudgetRefusal(activityRunId: String) -> ActivityDirective {
        .end(
            runId: activityRunId,
            settlement: .refusedForBudget,
            dismissal: dismissal(for: .refusedForBudget)
        )
    }

    // MARK: - Freshness

    /// What a surface says about the age of its data.
    public enum Staleness: Sendable, Equatable {
        case fresh
        case stale(age: TimeInterval)
        /// Nothing has ever been written. Distinct from stale: there is no old
        /// number to mislabel as current, so the surface shows its empty state.
        case never

        /// `data 4m old` — stated rather than shown as if current. The mock:
        /// "Stale is stated. It says so rather than showing a stale number as
        /// current."
        public var note: String? {
            switch self {
            case .fresh: return nil
            case .never: return "not connected"
            case let .stale(age): return "data \(formatAgo(age).replacingOccurrences(of: " ago", with: "")) old"
            }
        }
    }

    public static func staleness(ofSnapshotUpdatedAtMillis millis: Int, now: Date) -> Staleness {
        guard millis > 0 else { return .never }
        let written = Date(timeIntervalSince1970: Double(millis) / 1000)
        let age = now.timeIntervalSince(written)
        if age < 0 { return .fresh }
        return age > staleWindow ? .stale(age: age) : .fresh
    }
}
