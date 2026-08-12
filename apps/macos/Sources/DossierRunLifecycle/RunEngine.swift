import Foundation
import AppCore
import DossierKit

/// What the engine wants done next.
///
/// The engine decides and returns; it never spawns. That is the same discipline
/// `DossierRunners` applies to an invocation — an execution is a VALUE — and it
/// is what lets the whole recovery loop be asserted in `swift test` with no
/// subprocess, no network and no clock.
public enum EngineAction: Equatable, Sendable {
    /// Start this member. The caller resolves the execution and spawns it.
    case dispatch(runId: String, memberId: String)
    /// Tell someone. The copy is already resolved.
    case notify(runId: String, notice: RunNotice)
    /// This run reached a terminal state and has been journalled as such.
    case settled(runId: String, state: DossierKit.RunState)
}

/// The run lifecycle engine.
///
/// Owns `~/.dossier/runs/`, consumes the shell's intents, and is the only writer
/// of `~/.dossier/status.json`.
///
/// ## What makes this recoverable
///
/// Every method that changes anything appends to the journal FIRST and mutates
/// the in-memory record from that same event, so memory and disk cannot diverge:
/// there is no path that updates state without a durable record of why. A
/// process killed at any point resumes by replaying, and `recover` is what runs
/// on start.
///
/// ## What it refuses to do
///
/// It never re-dispatches a member whose spend is committed — that decision
/// belongs to `RecoveryGuard` and is not re-implemented here. It never decides a
/// budget; `BudgetGuard` does. It never builds an argv; `RunnerCatalogue` does.
/// Three features already own those answers and a fourth opinion is how they
/// come to disagree.
public final class RunEngine: @unchecked Sendable {
    private let journal: RunJournal
    private let writer: StatusWriter
    private let inbox: IntentInbox
    private let clock: () -> Date
    private let jitter: (TimeInterval) -> TimeInterval
    private let zoneOffset: Int

    /// Records keyed by run id. A cache of the journals, rebuilt by `recover`.
    private var records: [String: RunRecord] = [:]
    private var online = true

    public init(
        journal: RunJournal = RunJournal(),
        writer: StatusWriter = StatusWriter(),
        inbox: IntentInbox = IntentInbox(),
        clock: @escaping () -> Date = { Date() },
        jitter: @escaping (TimeInterval) -> TimeInterval = { Double.random(in: 0...$0) },
        zoneOffset: Int = TimeZone.current.secondsFromGMT()
    ) {
        self.journal = journal
        self.writer = writer
        self.inbox = inbox
        self.clock = clock
        self.jitter = jitter
        self.zoneOffset = zoneOffset
    }

    private var nowMillis: Int { Int(clock().timeIntervalSince1970 * 1000) }

    public var allRecords: [RunRecord] {
        records.values.sorted { $0.startedAt < $1.startedAt }
    }

    public func record(_ runId: String) -> RunRecord? { records[runId] }

    // MARK: - Journalling

    /// Appends an event and folds it into the record in one step.
    ///
    /// One method rather than two so there is no call site that can do only half
    /// of it. A mutation with no journal entry is a state the next recovery
    /// cannot rebuild; a journal entry with no mutation is a state the current
    /// process will act on wrongly until it restarts.
    @discardableResult
    private func commit(_ runId: String, _ make: (Int, Int) -> RunEvent) -> RunEvent? {
        let at = nowMillis
        let seq = (records[runId]?.lastSeq ?? 0) + 1
        let event = make(seq, at)

        do {
            try journal.append(event, runId: runId)
        } catch {
            // A journal that will not accept an append is a run that cannot be
            // made durable. Refusing to mutate is the safe half: the in-memory
            // state stays equal to what is on disk, so a restart is consistent
            // rather than a state nobody can explain.
            return nil
        }

        let existing = records[runId]
        var rebuilt = RunRecord.replay(
            id: runId,
            events: journal.load(runId: runId).events,
            offsetSeconds: zoneOffset
        )
        // `offline` is a property of the machine, not of the journal, so it
        // survives a rebuild rather than being reset by one.
        //
        // Written `!online` rather than `online == false` on purpose: Swift's
        // `??` binds TIGHTER than `==`, so `existing?.offline ?? online == false`
        // parses as `(existing?.offline ?? online) == false` and evaluates to the
        // opposite of what it reads like. It marked every run offline, and every
        // run then settled `paused` and never dispatched again — four tests
        // caught it and the code looked correct in review.
        rebuilt.offline = existing?.offline ?? !online
        records[runId] = rebuilt
        return event
    }

    // MARK: - Recovery

    /// Rebuilds every run from disk. Runs on start, before anything else.
    ///
    /// This is the answer to *"a crash of the UI does not affect an in-flight
    /// run"* and to the harder half of it — a crash of the ENGINE does not lose
    /// one either. A member with a dispatch and no terminal event is visibly
    /// unaccounted for after a replay, and `RunSettler` will not call its run
    /// done.
    @discardableResult
    public func recover() -> [String: JournalIntegrity] {
        var integrity: [String: JournalIntegrity] = [:]
        for runId in journal.knownRunIds() {
            let load = journal.load(runId: runId)
            integrity[runId] = load.integrity
            // A corrupt journal is still replayed as far as it parsed. Abandoning
            // the run would lose work that demonstrably happened, and the
            // integrity value is returned so the caller can say so out loud
            // rather than presenting a partial run as a whole one.
            var rebuilt = RunRecord.replay(id: runId, events: load.events, offsetSeconds: zoneOffset)
            rebuilt.offline = !online
            records[runId] = rebuilt
        }
        return integrity
    }

    // MARK: - Starting

    public struct StartRequest: Sendable {
        public let intentId: String
        public let title: String
        public let question: String
        public let runnerLine: String
        public let targetName: String
        public let originDeviceId: String
        public let estimateLowCents: Int
        public let estimateHighCents: Int
        /// The depth, carried so the band can be recomputed per member at
        /// dispatch time rather than inferred from the run-level estimate.
        public let tier: RunTier
        /// One entry per panel member: a stable id and the mono label.
        public let members: [(id: String, label: String)]

        public init(
            intentId: String, title: String, question: String, runnerLine: String,
            targetName: String, originDeviceId: String,
            estimateLowCents: Int, estimateHighCents: Int,
            tier: RunTier = .fast,
            members: [(id: String, label: String)]
        ) {
            self.intentId = intentId
            self.title = title
            self.question = question
            self.runnerLine = runnerLine
            self.targetName = targetName
            self.originDeviceId = originDeviceId
            self.estimateLowCents = estimateLowCents
            self.estimateHighCents = estimateHighCents
            self.tier = tier
            self.members = members
        }
    }

    /// Creates a run, or returns the existing one.
    ///
    /// Idempotent on the intent id, which is what makes replaying an intent
    /// harmless. Returns the run id and the dispatch actions its members need.
    @discardableResult
    public func start(_ request: StartRequest) -> (runId: String, actions: [EngineAction]) {
        let runId = "run_" + String(request.intentId.filter { $0.isLetter || $0.isNumber }.prefix(32)).lowercased()

        if records[runId] != nil {
            // Already created. Replaying an intent must not start a second run
            // or spend a second time.
            return (runId, [])
        }

        commit(runId) { seq, at in
            RunEvent(
                seq: seq, at: at, kind: .created,
                detail: "run created — \(request.members.count) member\(request.members.count == 1 ? "" : "s")",
                meta: RunEvent.RunMeta(
                    title: request.title,
                    question: request.question,
                    runnerLine: request.runnerLine,
                    targetName: request.targetName,
                    originDeviceId: request.originDeviceId,
                    estimateLowCents: request.estimateLowCents,
                    estimateHighCents: request.estimateHighCents,
                    tier: request.tier.rawValue
                )
            )
        }

        for member in request.members {
            commit(runId) { seq, at in
                RunEvent(seq: seq, at: at, kind: .memberAdded, memberId: member.id, detail: member.label)
            }
        }

        return (runId, request.members.map { .dispatch(runId: runId, memberId: $0.id) })
    }

    /// Records that a provider accepted a member's job and the estimate is on
    /// the ledger.
    ///
    /// **Call this BEFORE the dispatch it authorises**, not after. Written after,
    /// the one state that costs real money — provider accepted, no record of it —
    /// is reachable by any crash in the gap, and `RecoveryGuard` would then
    /// re-dispatch and buy a second report. Written before, the worst a crash
    /// leaves is a committed estimate against a run that did nothing, which is a
    /// reconcilable bookkeeping entry rather than an unreconcilable charge.
    ///
    /// **Idempotent while a reservation is open.** A member reached by a second
    /// dispatch — a retry, a tick after a recovery, an intent replayed across a
    /// restart — must not reserve twice against the same budget. Returns the
    /// member's open reservation *after* the call, so a caller or a test reads
    /// what is actually held rather than inferring it from whether an event was
    /// written.
    ///
    /// A `$0` reservation is a real call with a real event, not a skipped one:
    /// the free path and the metered path are the same path, so the metered case
    /// is never a branch that first runs in production.
    @discardableResult
    public func commitSpend(runId: String, memberId: String, cents: Int) -> Cents {
        guard let record = records[runId],
              let member = record.members.first(where: { $0.id == memberId }) else { return 0 }

        // Already holding one. Reserving again would debit a budget twice for a
        // single dispatch, which is how a ceiling refuses a run it should allow.
        //
        // The test is `committedAt`, NOT `committedCents > 0`: a subscription
        // runner reserves `$0`, so a cents-based guard reads "nothing reserved"
        // on every retry and appends another "reserved $0.00" line — an event
        // claiming a reservation it did not make, printed into the run's own
        // terminal block. `committedAt` is set by the commitment and cleared by
        // the release, so it answers "is one open" for free and paid alike.
        guard member.committedAt == nil else { return member.committedCents }

        commit(runId) { seq, at in
            RunEvent(
                seq: seq, at: at, kind: .spendCommitted, memberId: memberId,
                detail: "reserved \(Money.format(cents, .exact)) — the estimate's high end",
                cents: cents
            )
        }
        return records[runId]?.members.first(where: { $0.id == memberId })?.committedCents ?? 0
    }

    /// Gives a reservation back, because the dispatch it authorised never
    /// happened.
    ///
    /// The counterpart to `commitSpend`'s deliberate asymmetry: committing first
    /// means a crash can leave money reserved against a run that did nothing, and
    /// this is what makes that entry reconcilable rather than merely
    /// theoretically so.
    ///
    /// **It is not a refund.** A member that reached `running` keeps its estimate
    /// even when the run fails or is cancelled — the macOS mock says so twice
    /// ("the estimate already committed is not refunded") and
    /// `spec-DOS-keys-budgets` §6 makes it a rule. This is only ever called where
    /// no child existed.
    ///
    /// Releasing a reservation that was never made would subtract money the
    /// ledger never added, which is how a balance goes negative. The cloud's
    /// counterpart logs that case and releases nothing; here it appends nothing
    /// and returns `0` — returned rather than void so the no-op is assertable
    /// instead of assumed.
    @discardableResult
    public func releaseSpend(runId: String, memberId: String, reason: String) -> Cents {
        guard let record = records[runId],
              let member = record.members.first(where: { $0.id == memberId }),
              member.committedCents > 0 else { return 0 }

        let held = member.committedCents
        commit(runId) { seq, at in
            RunEvent(
                seq: seq, at: at, kind: .spendReleased, memberId: memberId,
                detail: "released \(Money.format(held, .exact)) — \(reason)",
                cents: held
            )
        }
        return held
    }

    public func dispatched(runId: String, memberId: String, detail: String) {
        commit(runId) { seq, at in
            RunEvent(seq: seq, at: at, kind: .memberDispatched, memberId: memberId, detail: detail)
        }
    }

    public func progressed(runId: String, memberId: String, detail: String) {
        commit(runId) { seq, at in
            RunEvent(seq: seq, at: at, kind: .memberProgress, memberId: memberId, detail: detail)
        }
    }

    // MARK: - Outcomes

    /// Record the generated title and one-line summary for a run.
    ///
    /// **This is the seam `DOS-run-host` §9.3 deferred**, and it carries a pair
    /// rather than producing one. Nothing in this app calls a model: the engine
    /// already generates this on every completed run and already meters it,
    /// reserving `UTILITY_CALL_BAND` under `title:<runId>` *before* the call and
    /// skipping entirely when no utility model is configured. A second call
    /// here would bill a provider key with nothing on any screen to say so,
    /// which is precisely the surprise the budget work exists to prevent.
    ///
    /// Passing an empty pair is how a caller records that generation ran and
    /// failed — `applyGeneratedPair` turns it into a stated `unavailable`
    /// rather than a `generated` label with nothing in it. **No summary is ever
    /// invented for a run with no output.**
    ///
    /// Journalled rather than written to the record directly, because the
    /// record is *"a CACHE of the journal, never a second source of truth"* and
    /// `SpendLedger` projects the money straight off these events.
    public func titleGenerated(runId: String, title: String, summary: String) {
        commit(runId) { seq, at in
            RunEvent(
                seq: seq, at: at, kind: .titleGenerated,
                detail: title.isEmpty ? "title generation failed" : "titled",
                generated: RunEvent.GeneratedPair(title: title, summary: summary)
            )
        }
    }

    public func succeeded(runId: String, memberId: String, detail: String) -> [EngineAction] {
        commit(runId) { seq, at in
            RunEvent(seq: seq, at: at, kind: .memberDone, memberId: memberId, detail: detail)
        }
        return settleIfFinished(runId)
    }

    /// A member died. Classify it, decide, journal the decision, and say what to
    /// do next.
    ///
    /// The classification and the decision both come from `DossierKit`, which is
    /// pinned to `packages/contract` by shared fixtures. This method's own job is
    /// only to supply the evidence honestly — in particular `spendCommitted`,
    /// which it reads from the record rather than from the caller, because a
    /// caller that forgot to pass it would silently re-enable the branch that
    /// buys a second report.
    public func failed(
        runId: String,
        memberId: String,
        evidence: FailureEvidence,
        phase: AttemptPhase,
        retryAfter: TimeInterval? = nil
    ) -> [EngineAction] {
        failed(
            runId: runId,
            memberId: memberId,
            classification: FailureClassifier.classify(evidence),
            phase: phase,
            retryAfter: retryAfter
        )
    }

    /// The same decision, for a failure that has already been classified.
    ///
    /// Added for the one caller that has no process debris to classify: a
    /// **pre-spawn refusal**, where the runner guard re-probed the machine and it
    /// said no. `FailureClassifier` reads the wreckage of a dead child, and there
    /// is none — handing it a sentence this product wrote would be asking one of
    /// our own strings to classify itself. `RefusalBridge` maps the refusal onto
    /// this vocabulary instead, and the decision below is unchanged.
    ///
    /// Everything after this line is what `failed(evidence:)` has always done, so
    /// there is one recovery decision rather than two.
    public func failed(
        runId: String,
        memberId: String,
        classification failure: FailureClass,
        phase: AttemptPhase,
        retryAfter: TimeInterval? = nil,
        refusal: RunRefusal? = nil
    ) -> [EngineAction] {
        guard let record = records[runId],
              let member = record.members.first(where: { $0.id == memberId }) else { return [] }

        let action = RecoveryGuard.decide(
            failure: failure,
            phase: phase,
            // Read from the journal-derived record, never taken on trust from the
            // call site. This is the input the money rule turns on.
            spendCommitted: member.spendCommitted,
            transientAttemptsUsed: member.attempt,
            retryAfter: retryAfter,
            now: clock(),
            jitter: jitter
        )

        switch action {
        case let .retry(_, attempt, delay):
            commit(runId) { seq, at in
                RunEvent(
                    seq: seq, at: at, kind: .memberRetrying, memberId: memberId,
                    detail: "\(failure.rawValue), attempt \(attempt) of \(RunLifecycle.maxTransientAttempts)",
                    failure: failure.rawValue,
                    attempt: attempt,
                    resumeAt: at + Int(delay * 1000)
                )
            }
            // A retrying member parks until its delay elapses; `tick` re-dispatches
            // it. Returning a dispatch here would ignore the backoff entirely.
            return []

        case let .park(resumeAt):
            commit(runId) { seq, at in
                RunEvent(
                    seq: seq, at: at, kind: .memberParked, memberId: memberId,
                    detail: "rate limited — waiting for capacity",
                    failure: failure.rawValue,
                    resumeAt: Int(resumeAt.timeIntervalSince1970 * 1000)
                )
            }
            return []

        case .pause:
            return pause(runId: runId)

        case let .fail(_, reason):
            commit(runId) { seq, at in
                RunEvent(
                    seq: seq, at: at, kind: .memberFailed, memberId: memberId,
                    detail: reason, failure: failure.rawValue,
                    // Carried only on the terminal branch. A refusal that
                    // retried would not be a refusal — `RunDispatcher` classifies
                    // a spend refusal `.permanent` precisely because the ceiling
                    // does not move on a backoff.
                    refusal: refusal
                )
            }
            return settleIfFinished(runId)
        }
    }

    // MARK: - Questions

    public func askQuestion(
        runId: String, questionId: String, prompt: String, ordinal: Int, total: Int
    ) -> [EngineAction] {
        guard let record = records[runId] else { return [] }
        commit(runId) { seq, at in
            RunEvent(
                seq: seq, at: at, kind: .questionAsked, memberId: questionId,
                detail: prompt, attempt: ordinal, cents: total
            )
        }
        return [.notify(
            runId: runId,
            notice: RunNotices.notice(kind: .question, runTitle: record.title, questionPrompt: prompt)
        )]
    }

    public func answerQuestion(runId: String, answeredByDeviceId: String) -> [EngineAction] {
        commit(runId) { seq, at in
            RunEvent(
                seq: seq, at: at, kind: .questionAnswered, memberId: answeredByDeviceId,
                detail: "answered"
            )
        }
        return []
    }

    // MARK: - Network

    /// The network came or went.
    ///
    /// Pausing costs nothing and re-charges nothing, so every live run pauses
    /// together and resumes together. The mock is explicit: *"They resume on
    /// their own when the connection returns. Nothing is lost and nothing is
    /// re-charged."*
    @discardableResult
    public func networkChanged(online isOnline: Bool) -> [EngineAction] {
        guard isOnline != online else { return [] }
        online = isOnline
        var actions: [EngineAction] = []
        for (runId, record) in records {
            let state = record.decision(now: nowMillis).state
            guard state.isLive || state == .awaitingAnswer else { continue }
            actions += isOnline ? resume(runId: runId) : pause(runId: runId)
        }
        return actions
    }

    private func pause(runId: String) -> [EngineAction] {
        guard records[runId]?.offline != true else { return [] }
        commit(runId) { seq, at in
            RunEvent(seq: seq, at: at, kind: .paused, detail: "paused — offline")
        }
        records[runId]?.offline = true
        return []
    }

    private func resume(runId: String) -> [EngineAction] {
        guard records[runId]?.offline == true else { return [] }
        commit(runId) { seq, at in
            RunEvent(seq: seq, at: at, kind: .resumed, detail: "connection returned — resuming")
        }
        records[runId]?.offline = false
        return dispatchesReady(runId: runId)
    }

    // MARK: - Sleep

    /// The Mac slept and has woken. Restart every live run's stall window.
    ///
    /// A sleeping Mac makes no forward progress and has lost nothing: the spawned
    /// child was suspended with the machine and resumes with it. Without this, a
    /// Mac that slept for eight hours wakes and immediately settles every live run
    /// `stalled` — a terminal state, a menu bar demanding attention, and a Live
    /// Activity ended, for runs that are alive.
    ///
    /// It uses an event that already exists rather than adding a state. `.resumed`
    /// replays through `touch`, which is exactly the property wanted; and `commit`
    /// preserves the record's own `offline` flag across a rebuild, so waking a Mac
    /// that is also offline does not silently un-pause it.
    ///
    /// A settled run is left alone. Waking a machine does not un-finish anything.
    @discardableResult
    public func machineWoke(after sleptFor: TimeInterval) -> [EngineAction] {
        guard sleptFor > 0 else { return [] }
        let spell = Elapsed.format(sleptFor, .words)

        for runId in records.keys.sorted() {
            guard let record = records[runId], record.finishedAt == nil else { continue }
            let state = record.decision(now: nowMillis).state
            guard state.isLive || state == .awaitingAnswer || state == .stalled else { continue }

            commit(runId) { seq, at in
                RunEvent(
                    seq: seq, at: at, kind: .resumed,
                    detail: "this Mac slept for \(spell) — the stall window restarts from now, "
                        + "and nothing was lost"
                )
            }
        }
        // No dispatches. A member that was running is still running; one that was
        // parked resumes on its own deadline through `tick`.
        return []
    }

    // MARK: - Cancelling

    public func cancel(runId: String) -> [EngineAction] {
        guard records[runId] != nil else { return [] }
        commit(runId) { seq, at in
            RunEvent(seq: seq, at: at, kind: .cancelled, detail: "stopped")
        }
        return settleIfFinished(runId, force: true)
    }

    // MARK: - The tick

    /// Advances every run: resumes members whose wait has elapsed, and settles
    /// runs that have finished or stalled.
    ///
    /// Called on a timer. Everything it does is derived from the records, so a
    /// tick that never runs delays work but cannot corrupt it — and a tick that
    /// runs twice does nothing the first did not already do.
    public func tick() -> [EngineAction] {
        var actions: [EngineAction] = []
        for runId in records.keys.sorted() {
            guard let record = records[runId] else { continue }
            if record.offline { continue }
            let state = record.decision(now: nowMillis).state
            if state.isLive || state == .awaitingAnswer {
                actions += dispatchesReady(runId: runId)
            }
            actions += settleIfFinished(runId)
        }
        return actions
    }

    /// Members whose retry delay or capacity park has elapsed.
    private func dispatchesReady(runId: String) -> [EngineAction] {
        guard let record = records[runId], record.openQuestion == nil else { return [] }
        let now = nowMillis
        return record.members.compactMap { member in
            switch member.state {
            case .pending:
                return .dispatch(runId: runId, memberId: member.id)
            case .retrying, .parked:
                guard let resumeAt = member.resumeAt, now >= resumeAt else { return nil }
                return .dispatch(runId: runId, memberId: member.id)
            default:
                return nil
            }
        }
    }

    /// Journals a settlement when the run has reached a terminal state.
    ///
    /// The terminal decision is `RunSettler`'s, never this method's: it asks and
    /// records the answer. That is what keeps the invariant — no run is called
    /// done with an unsettled member — in exactly one place for both languages.
    private func settleIfFinished(_ runId: String, force: Bool = false) -> [EngineAction] {
        guard let record = records[runId], record.finishedAt == nil else { return [] }
        let decision = record.decision(now: nowMillis)

        let terminal: Set<DossierKit.RunState> = [.done, .failed, .cancelled, .stalled]
        guard force || terminal.contains(decision.state) else { return [] }

        // Reconcile before settling, so the settlement is the last event on the
        // run and a reader that stops there sees the final position.
        //
        // Only members that never reached `running`. A member that got a child
        // keeps its estimate however the run ended — the mock states it for both
        // the cancelled and the failed card — because we cannot prove nothing was
        // spent, and erring against the wallet is the direction taken everywhere
        // else here. A member that never got one spent nothing, and leaving its
        // reservation open would strand money against a budget for ever: the run
        // is terminal, so nothing will ever release it later.
        for member in record.members where !member.everDispatched && member.committedCents > 0 {
            releaseSpend(
                runId: runId, memberId: member.id,
                reason: "never dispatched, so nothing was spent"
            )
        }

        commit(runId) { seq, at in
            RunEvent(
                seq: seq, at: at, kind: .settled,
                detail: decision.reason ?? "complete"
            )
        }

        // Re-read: the releases above rebuilt the record.
        guard let settled = records[runId] else { return [] }

        let kind: RunNoticeKind
        switch decision.state {
        case .done: kind = .landed
        case .stalled: kind = .stalled
        default: kind = .failed
        }

        return [
            .settled(runId: runId, state: decision.state),
            .notify(
                runId: runId,
                notice: RunNotices.notice(
                    kind: kind,
                    runTitle: settled.title,
                    summary: settled.summary,
                    reason: decision.reason
                )
            ),
        ]
    }

    // MARK: - Publishing

    /// Writes the shell's status file.
    ///
    /// Budgets, fleet and spend are passed through from their owning features —
    /// this engine forms no opinion about a budget, which is guaranteed by there
    /// being no code here that could. `runners` is passed through for the same
    /// reason and by the same rule: the host probes, this publishes, and nothing
    /// in between decides whether a binary is usable.
    public func publish(
        machine: StatusSnapshot.Machine,
        budgets: [StatusSnapshot.Budget],
        fleet: StatusSnapshot.Fleet,
        spendThisMonth: StatusSnapshot.Spend?,
        vault: StatusSnapshot.VaultStatus = .unreported,
        runners: [StatusSnapshot.RunnerOption] = [],
        notices: [StatusSnapshot.Attention] = []
    ) throws {
        let snapshot = writer.compose(
            records: allRecords,
            machine: machine,
            budgets: budgets,
            fleet: fleet,
            spendThisMonth: spendThisMonth,
            vault: vault,
            online: online,
            now: nowMillis,
            runners: runners,
            notices: notices
        )
        try writer.write(snapshot)
    }
}
