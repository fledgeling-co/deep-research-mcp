import Foundation
import AppCore
import DossierKit
import DossierRunners

/// Which runner a panel member is, and what it is being asked.
public struct MemberPlan: Equatable, Sendable {
    public let runner: RunnerID
    public let job: RunnerJob

    public init(runner: RunnerID, job: RunnerJob) {
        self.runner = runner
        self.job = job
    }
}

/// What a member id means.
///
/// A seam rather than a constant because a cloud run and a local run answer it
/// differently, and this dispatcher only knows how to answer it locally.
public protocol RunPlanning: Sendable {
    func plan(for member: RunRecord.Member, in record: RunRecord) -> MemberPlan?
}

/// The local answer: a member id **is** a `RunnerID`.
///
/// `RunRecord.Member` carries an id and a label separately, and this uses the
/// split rather than working around it — the id is the machine's name for the
/// runner (`claudeOpus`), the label is the mono text the terminal block prints
/// (`claude-cli`). A run with both Claude rows has two members with distinct ids
/// and the same binary, which is exactly what the picker shows.
public struct CataloguePlanner: RunPlanning {
    public init() {}

    public func plan(for member: RunRecord.Member, in record: RunRecord) -> MemberPlan? {
        guard let runner = RunnerID(rawValue: member.id) else { return nil }
        // `AppCore.CostBand` explicitly: `DossierKit` declares one too, and this
        // file imports both. `RunnerJob` takes the shell's.
        let estimate: AppCore.CostBand = record.estimateHighCents > 0
            ? .estimate(
                low: Decimal(record.estimateLowCents) / 100,
                high: Decimal(record.estimateHighCents) / 100
            )
            : .free
        return MemberPlan(
            runner: runner,
            job: RunnerJob(question: record.question, usesSkill: true, meteredEstimate: estimate)
        )
    }
}

/// The adapter behind `EngineAction.dispatch`.
///
/// `DOS-runners` produced an execution as a **value** and `DOS-run-lifecycle`
/// produced an action as a **value**, and both stopped here on purpose. This is
/// what stands between those two values and a running `claude` — and it is
/// injected, so every recovery test in `RunStoreTests` still runs with no
/// subprocess, no network and no clock.
///
/// ## Three things it deliberately does not do
///
/// **It never builds an invocation.** The only `RunnerInvocation` it can reach is
/// the one inside `RunnerDecision.accepted`, which `RunnerGuard` alone produces.
/// So there is no path that spawns without having passed the re-probe, and that
/// is a property of the code's shape rather than of remembering to call it.
///
/// **It never classifies a failure.** A dead child's evidence goes to
/// `FailureClassifier` untouched; a refusal goes through `RefusalBridge` onto the
/// same vocabulary. `RecoveryGuard` decides in both cases.
///
/// **It forms no opinion about money.** `BudgetGuard` belongs to
/// `DOS-keys-budgets`. It *asks* a `SpendAuthorising` before every spawn and acts
/// on the answer, which is the same arrangement it has with `RunnerGuard`: the
/// decision is somebody else's and this file cannot reach around it, because the
/// only thing here that knows a number is the one the authority returned.
///
/// ## Threading
///
/// `RunEngine` is not thread-safe and the spawner's handlers arrive on background
/// queues, so every touch of the engine goes through one recursive lock. Recursive
/// because a spawner may call a handler synchronously from inside `spawn`, and a
/// fake that does so must not deadlock the suite that uses it.
public final class RunDispatcher: @unchecked Sendable {
    /// Five seconds, which is `ShellStore.pollInterval`.
    ///
    /// Journalling faster than the shell reads is work nobody can see, and each
    /// append costs a full journal replay — see `RunTranscript` for why that
    /// matters. The raw output is not throttled; only what reaches the journal is.
    public static let defaultProgressInterval: TimeInterval = 5

    /// How much stderr is kept to hand to the classifier.
    ///
    /// A tail rather than the whole of it: classification reads patterns, and a
    /// 40 MB transcript inside a `FailureEvidence` would be carried into a journal
    /// event and from there into `status.json`. A CLI's fatal line lives in the
    /// last few hundred bytes.
    public static let stderrTailBytes = 4 * 1024

    private let engine: RunEngine
    private let spawner: ProcessSpawning
    private let transcript: RunTranscript
    private let planner: RunPlanning
    private let authority: SpendAuthorising
    private let probe: @Sendable () -> [RunnerStatus]
    private let ambientEnvironment: [String: String]
    private let sleepDetector: SleepDetector
    private let clock: @Sendable () -> Date
    private let progressInterval: TimeInterval
    private let terminateGrace: TimeInterval
    private let deliver: @Sendable ([EngineAction]) -> Void

    private let lock = NSRecursiveLock()
    private var live: [String: LiveMember] = [:]

    private struct LiveMember {
        var child: SpawnedChild?
        var lastJournalledAt: Date
        var pendingLine: String?
        var lastLine: String?
        var stderrTail: String = ""
        /// Set by `cancel`. Its exit is then ours rather than the run's, and
        /// reporting it as a failure would fail a run the person already stopped.
        var cancelled = false
    }

    public init(
        engine: RunEngine,
        spawner: ProcessSpawning = SystemProcessSpawner(),
        transcript: RunTranscript = RunTranscript(),
        planner: RunPlanning = CataloguePlanner(),
        // Defaults to the unbudgeted authority: a Mac with no ceilings set still
        // records what it spent, and every existing suite keeps running with no
        // money in it.
        authority: SpendAuthorising = UnbudgetedSpendAuthority(),
        probe: @escaping @Sendable () -> [RunnerStatus] = { RunnerProbe().probeAll() },
        ambientEnvironment: [String: String] = ProcessInfo.processInfo.environment,
        sleepDetector: SleepDetector = SleepDetector(),
        clock: @escaping @Sendable () -> Date = { Date() },
        progressInterval: TimeInterval = RunDispatcher.defaultProgressInterval,
        terminateGrace: TimeInterval = 5,
        deliver: @escaping @Sendable ([EngineAction]) -> Void = { _ in }
    ) {
        self.engine = engine
        self.spawner = spawner
        self.transcript = transcript
        self.planner = planner
        self.authority = authority
        self.probe = probe
        self.ambientEnvironment = ambientEnvironment
        self.sleepDetector = sleepDetector
        self.clock = clock
        self.progressInterval = progressInterval
        self.terminateGrace = terminateGrace
        self.deliver = deliver
    }

    // MARK: - Performing

    /// Acts on every `dispatch`, and returns everything else untouched.
    ///
    /// `notify` and `settled` are the caller's — this feature has no notifier and
    /// inventing one here would be a second opinion about copy that `RunNotices`
    /// already owns. Actions produced *by* a dispatch (a settlement, a notice)
    /// join the returned list, so nothing a caller needs is swallowed.
    @discardableResult
    public func perform(_ actions: [EngineAction]) -> [EngineAction] {
        lock.lock()
        defer { lock.unlock() }

        var remaining: [EngineAction] = []
        for action in actions {
            switch action {
            case let .dispatch(runId, memberId):
                remaining += dispatch(runId: runId, memberId: memberId)
            case .notify, .settled:
                remaining.append(action)
            }
        }
        return remaining
    }

    /// One turn of the loop: notice a sleep, advance the engine, act on it.
    @discardableResult
    public func tick(
        now: Date? = nil,
        uptime: TimeInterval = SleepDetector.uptime()
    ) -> [EngineAction] {
        lock.lock()
        defer { lock.unlock() }

        // Before the tick, never after: `tick` is what settles a stalled run, and
        // a wake that arrived second would restart a window on a run already
        // called dead.
        if let slept = sleepDetector.observe(now: now ?? clock(), uptime: uptime) {
            engine.machineWoke(after: slept)
        }
        return perform(engine.tick())
    }

    /// Stops a run: the process groups first, then the engine.
    ///
    /// Marking the members cancelled before signalling is what stops their exits
    /// being reported as failures — the run is settled by the time they land, and
    /// a `SIGTERM` we sent is not evidence about the job.
    @discardableResult
    public func cancel(runId: String) -> [EngineAction] {
        lock.lock()
        defer { lock.unlock() }

        for (key, member) in live where key.hasPrefix("\(runId)/") {
            live[key]?.cancelled = true
            member.child?.terminateGroup(graceSeconds: terminateGrace)
        }
        return engine.cancel(runId: runId)
    }

    /// True while this member has a child of ours. Exposed for the suite and for
    /// a caller that wants to know whether a run is genuinely executing.
    public func isExecuting(runId: String, memberId: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return live["\(runId)/\(memberId)"]?.child?.isRunning ?? false
    }

    /// Exclusive access to the engine.
    ///
    /// `RunEngine` is not thread-safe, and this dispatcher is what made it
    /// concurrent — a spawner's handlers arrive on background queues. So it owns
    /// the lock, and anyone who needs to read a record or publish a status file
    /// while children are running comes through here. Reaching for the engine
    /// directly instead is a data race that appears only under load.
    public func withEngine<T>(_ body: (RunEngine) throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body(engine)
    }

    // MARK: - One dispatch

    private func dispatch(runId: String, memberId: String) -> [EngineAction] {
        // A member that already has a live child of ours is not dispatched again.
        //
        // `dispatchesReady` returns only pending, retrying and parked members, so
        // this should be unreachable — but "should be unreachable" is how a run
        // ends up with two children against one provider, and the cost of that is
        // a second charge rather than a second log line. The guard is one lookup.
        if live["\(runId)/\(memberId)"]?.child?.isRunning == true { return [] }

        guard let record = engine.record(runId),
              let member = record.members.first(where: { $0.id == memberId }) else { return [] }

        guard let plan = planner.plan(for: member, in: record) else {
            return refuse(
                runId: runId, memberId: memberId,
                stating: "`\(memberId)` names no runner this Mac knows how to start.",
                as: .permanent
            )
        }

        // The pre-spend guard, at process time rather than at plan time (CP §6.14).
        // A run parked behind a rate limit for an hour is chosen with one picture
        // of the machine and started with another.
        //
        // `selectedWhen` is empty because nothing records what the picker showed
        // — the composer that would is not built. The consequence is only in the
        // copy: a refusal reads "Claude cannot run this" rather than "Claude
        // stopped being usable between choosing it and starting". Passing a
        // fabricated snapshot to get the better sentence would be claiming to
        // know something this process does not.
        let decision = RunnerGuard.decide(
            chosen: plan.runner,
            selectedWhen: [],
            reprobe: probe,
            job: plan.job,
            ambientEnvironment: ambientEnvironment,
            now: clock()
        )

        switch decision {
        case let .refused(refusal):
            // An ambiguous binary reaches here and stops here. `RunnerGuard` is
            // the only producer of an execution, so there is nothing to spawn.
            return refuse(
                runId: runId, memberId: memberId,
                stating: refusal.message,
                as: RefusalBridge.classify(refusal.stateNow)
            )

        case let .accepted(_, execution):
            switch execution {
            case let .subprocess(invocation):
                // A reservation this member already holds is one that was
                // already authorised, so asking again would be asking a second
                // time about the same money.
                //
                // It would also refuse runs it should allow. A member's own open
                // reservation is in the standings the authority reads, so a run
                // that reserved its ceiling and then crashed before spawning
                // would, on recovery, be refused **against its own
                // reservation** — the budget would look spent by the very run
                // asking to use it, and a recoverable run would die of its own
                // bookkeeping.
                guard member.committedAt == nil else {
                    return spawn(invocation, runId: runId, memberId: memberId, plan: plan)
                }

                // The pre-spend decision, AFTER the runner guard and BEFORE the
                // spawn. After, because the runner that will actually execute is
                // the one to charge for — the guard is the only producer of an
                // execution, so this is the first point the answer is known.
                // Before, because CP §6.14 applied to money: no child may exist
                // without a durable record of what it is allowed to cost.
                switch authority.authorise(SpendRequest(
                    runId: runId, memberId: memberId,
                    runner: plan.runner,
                    // The tier the run was started at. A journal written before
                    // the field existed has none, and `fast` is the same default
                    // `StartRequestFactory` applies to an absent or unreadable
                    // tier — a typo must not buy the bigger run.
                    tier: record.tier ?? .fast
                )) {
                case let .refused(refusal):
                    // A value, rendered. `refusal.message` is the sentence the
                    // mock's card carries — "Estimated $3–7; $0.00 of $25.00
                    // remains this period. Nothing has been charged." — and it
                    // travels verbatim rather than being rebuilt from a code.
                    //
                    // `.permanent` because retrying refuses again: the ceiling
                    // does not move on a backoff, and burning 30 attempts
                    // against a budget is how a refusal reads as a hang.
                    return refuse(
                        runId: runId, memberId: memberId,
                        stating: refusal.message,
                        as: .permanent,
                        // The card's parts, carried rather than left to be
                        // parsed back out of the sentence above. `headline` is
                        // `BudgetGuard`'s own — the same function `apps/api`
                        // heads its refusal with — so the Mac and the server say
                        // the same words about the same ceiling.
                        refusing: RunRefusal(
                            headline: BudgetGuard.headline(for: [refusal]),
                            detail: refusal.message,
                            providerId: refusal.provider.rawValue,
                            providerLabel: refusal.providerLabel,
                            resetLabel: refusal.periodResetLabel
                        )
                    )

                case let .allowed(cents):
                    // Zero is a normal answer and takes the same path. The free
                    // case and the metered case are one code path, so the
                    // metered one is not a branch that first runs in production.
                    engine.commitSpend(runId: runId, memberId: memberId, cents: cents)
                    return spawn(invocation, runId: runId, memberId: memberId, plan: plan)
                }

            case .hostedSDK:
                // Stated rather than failed opaquely. The Vercel AI SDK is a
                // library call against a key this feature is not allowed to read,
                // and it has no argv for a process spawner to run.
                return refuse(
                    runId: runId, memberId: memberId,
                    stating: "The Vercel AI SDK has no command line, so this Mac cannot spawn it. "
                        + "Nothing has started and nothing has been charged.",
                    as: .permanent
                )
            }
        }
    }

    /// Journals what the machine said, then lets `RecoveryGuard` decide.
    ///
    /// Two events rather than one: the first is the sentence a person can act on,
    /// in the run's own output; the second is the decision. Collapsing them would
    /// lose whichever of the two the reader needed.
    private func refuse(
        runId: String, memberId: String, stating message: String, as failure: FailureClass,
        refusing refusal: RunRefusal? = nil
    ) -> [EngineAction] {
        engine.progressed(runId: runId, memberId: memberId, detail: message)
        return engine.failed(
            runId: runId, memberId: memberId, classification: failure, phase: .dispatching,
            refusal: refusal
        )
    }

    private func spawn(
        _ invocation: RunnerInvocation, runId: String, memberId: String, plan: MemberPlan
    ) -> [EngineAction] {
        let descriptor = RunnerCatalogue.descriptor(for: plan.runner)
        let key = "\(runId)/\(memberId)"

        // Append, then act (CP §6.14). A crash between these two lines leaves a
        // member marked running that never ran, which the settler will report as
        // unaccounted for. The other order leaves a spawned child doing paid work
        // nobody has a record of.
        engine.dispatched(runId: runId, memberId: memberId, detail: "running — \(descriptor.modelLine)")
        live[key] = LiveMember(child: nil, lastJournalledAt: clock(), pendingLine: nil, lastLine: nil)

        do {
            // `self` is captured STRONGLY, and that is the decision rather than an
            // oversight. A weakly-captured dispatcher that is released while a
            // child is still running silently loses that child's exit: the member
            // stays `running` for ever, the run stalls fifteen minutes later, and
            // a completed report is reported as lost work — the exact defect this
            // whole feature is written against. There is no cycle to fear: the
            // closures are held by the spawner's queues, not by the child this
            // dispatcher registers.
            let child = try spawner.spawn(
                invocation,
                onLine: { channel, line in
                    self.received(line, on: channel, runId: runId, memberId: memberId)
                },
                onExit: { exit in
                    self.exited(exit, runId: runId, memberId: memberId)
                }
            )
            // Only if the member is still here: a spawner that reports an exit
            // synchronously has already finished and removed it, and re-adding a
            // dead child would leave a run looking live for ever.
            if live[key] != nil { live[key]?.child = child }
            return []
        } catch {
            live.removeValue(forKey: key)
            // The dispatch this reservation authorised did not happen. No child
            // exists, no tokens were spent, and leaving the estimate held would
            // debit a budget for work that provably never started — the one shape
            // committing-before-spawning creates, and the reason `releaseSpend`
            // exists. Not a refund: a member that RAN keeps its estimate however
            // it ended.
            engine.releaseSpend(
                runId: runId, memberId: memberId,
                reason: "the runner never started, so nothing was spent"
            )
            // Real evidence of a real attempt, handed to the existing classifier.
            // Nothing here decides what a failed `posix_spawn` means: it returns
            // transient by default, which is the answer lifeline's numbers support.
            engine.progressed(
                runId: runId, memberId: memberId,
                detail: "could not start \(descriptor.label): \(error)"
            )
            return engine.failed(
                runId: runId, memberId: memberId,
                evidence: FailureEvidence(stderr: "could not start the runner: \(error)"),
                phase: .dispatching
            )
        }
    }

    // MARK: - The child speaking

    private func received(_ line: String, on channel: OutputChannel, runId: String, memberId: String) {
        lock.lock()
        defer { lock.unlock() }

        let key = "\(runId)/\(memberId)"
        guard live[key] != nil else { return }

        // The transcript is never throttled. It is the record of what actually
        // happened, and a record with gaps in it is not one.
        transcript.append(line, channel: channel, runId: runId, memberId: memberId)

        live[key]?.lastLine = line
        live[key]?.pendingLine = line
        if channel == .standardError {
            var tail = (live[key]?.stderrTail ?? "") + line + "\n"
            if tail.utf8.count > Self.stderrTailBytes {
                tail = String(tail.suffix(Self.stderrTailBytes))
            }
            live[key]?.stderrTail = tail
        }

        let now = clock()
        let since = now.timeIntervalSince(live[key]?.lastJournalledAt ?? now)
        guard since >= progressInterval else { return }
        journalPending(runId: runId, memberId: memberId, at: now)
    }

    /// Writes the newest line to the journal and clears the pending one.
    private func journalPending(runId: String, memberId: String, at now: Date) {
        let key = "\(runId)/\(memberId)"
        guard let pending = live[key]?.pendingLine else { return }
        engine.progressed(runId: runId, memberId: memberId, detail: Self.trim(pending))
        live[key]?.pendingLine = nil
        live[key]?.lastJournalledAt = now
    }

    /// A terminal-block line, not a paragraph.
    private static func trim(_ line: String) -> String {
        line.count <= 240 ? line : String(line.prefix(239)) + "…"
    }

    private func exited(_ exit: ProcessExit, runId: String, memberId: String) {
        lock.lock()
        defer { lock.unlock() }

        let key = "\(runId)/\(memberId)"
        guard let member = live.removeValue(forKey: key) else { return }
        transcript.finish(runId: runId, memberId: memberId)

        // Whatever the throttle was holding, always. The line that explains a
        // failure is exactly the one an interval would otherwise eat.
        if let pending = member.pendingLine {
            engine.progressed(runId: runId, memberId: memberId, detail: Self.trim(pending))
        }

        // Our own SIGTERM is not evidence about the job. The run was settled by
        // `cancel` before the signal was sent.
        guard !member.cancelled else { return }

        if exit.succeeded {
            deliver(engine.succeeded(
                runId: runId, memberId: memberId,
                detail: member.lastLine.map(Self.trim) ?? "done — the runner exited 0 with no output"
            ))
            return
        }

        // The existing rules, unmodified. `FailureClassifier` already answers
        // this — *"a killed process is temporary … never evidence that the job
        // itself is impossible"* — so a `SIGKILL` is transient by its default
        // branch and `unknown option --effort` is permanent by a pattern that was
        // already there.
        deliver(engine.failed(
            runId: runId, memberId: memberId,
            evidence: FailureEvidence(
                exitCode: exit.code,
                signal: exit.signalName,
                stderr: member.stderrTail.isEmpty ? member.lastLine : member.stderrTail
            ),
            // Always `.dispatching`, and this is a statement about CLIs rather
            // than a default. `.awaiting` means recovery would RE-POLL a job the
            // provider already holds; a locally spawned CLI offers no handle to
            // re-poll with, so recovery always re-dispatches — which is precisely
            // the case the money rule refuses when spend is committed.
            phase: .dispatching
        ))
    }
}
