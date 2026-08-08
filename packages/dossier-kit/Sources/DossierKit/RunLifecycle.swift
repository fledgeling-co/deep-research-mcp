import Foundation

/// The run lifecycle — the Swift half of `packages/contract/src/lifecycle.ts`.
///
/// The Mac is the executor. It runs a 4–60 minute research job through a CLI it
/// spawned itself, so it decides on its own what a dead runner means and what to
/// do about it — with no server involved and, quite often, with no network. Two
/// implementations of "should this retry" that disagree is not an inconsistency,
/// it is a way to buy a second report or to abandon one already paid for.
///
/// Pinned to the TypeScript by `packages/contract/src/lifecycle.fixtures.json`,
/// which `RunLifecycleTests` and `lifecycle.test.ts` both read. Editing either
/// implementation alone fails the other side's suite.
///
/// ## Why the defaults are the way round
///
/// lifeline measured this exact failure class on this exact shape of work:
/// across 1,054 workflow runs 646 had quietly lost at least one agent, and of
/// 1,816 dead agents **every cause but one was temporary**. The natural
/// implementation treats an unrecognised error as fatal because "unknown" feels
/// like "bad"; that answer is wrong 1,815 times out of 1,816. Permanence is
/// proven here, never assumed.

// MARK: - Constants the mocks state

public enum RunLifecycle {
    /// `grok-cli retrying — rate limited, attempt 2 of 30`, written in three
    /// mocks and equal to lifeline's own cap. One ceiling, not one per runner:
    /// it exists to bound a loop, not to model a vendor.
    public static let maxTransientAttempts = 30

    /// `no forward progress for 15m — marked stalled`.
    public static let stallWindow: TimeInterval = 15 * 60

    public static let backoffBase: TimeInterval = 2
    public static let backoffCap: TimeInterval = 5 * 60

    /// A usage cap resolves on a clock rather than a counter, so this is a poll
    /// interval and not a backoff.
    public static let defaultPark: TimeInterval = 5 * 60

    /// A park never waits longer than this without re-checking, whatever a
    /// `Retry-After` claims: a park that never re-checks is indistinguishable
    /// from a dead run.
    public static let maxPark: TimeInterval = 60 * 60
}

// MARK: - Run and member state

/// The states a whole run can be in.
///
/// `awaitingAnswer` and `stalled` are added by this feature. The merged
/// `StatusSnapshot.RunState` carried neither, and the brief requires stalled to
/// be reported distinctly from failed and from running.
public enum RunState: String, Codable, Sendable, Equatable, CaseIterable {
    case running
    case retrying
    case awaitingAnswer
    case paused
    case stalled
    case done
    case failed
    case cancelled

    /// Live means "may still progress without a person doing anything".
    /// `awaitingAnswer` is deliberately not live: it is blocked on a person.
    public var isLive: Bool {
        self == .running || self == .retrying || self == .paused
    }
}

/// The states one panel member can be in.
///
/// The mocks draw member counts (`2 running · 2 done · 1 retrying`) beside one
/// run state, so the two levels are genuinely different and neither is derived
/// by counting the other.
public enum MemberState: String, Codable, Sendable, Equatable, CaseIterable {
    case pending
    case running
    case retrying
    case parked
    case done
    case failed

    /// Terminal means "will not change on its own".
    public var isTerminal: Bool { self == .done || self == .failed }
}

// MARK: - Failure classification

public enum FailureClass: String, Codable, Sendable, Equatable, CaseIterable {
    case transient
    case capacity
    case offline
    case permanent
}

/// Where an attempt was when it died, which decides whether recovery would
/// RE-DISPATCH or merely RE-POLL. See `RecoveryGuard.decide`.
public enum AttemptPhase: String, Codable, Sendable, Equatable {
    case dispatching
    case awaiting
}

public struct FailureEvidence: Sendable, Equatable {
    public let exitCode: Int32?
    public let signal: String?
    public let stderr: String?
    public let httpStatus: Int?

    public init(exitCode: Int32? = nil, signal: String? = nil, stderr: String? = nil, httpStatus: Int? = nil) {
        self.exitCode = exitCode
        self.signal = signal
        self.stderr = stderr
        self.httpStatus = httpStatus
    }
}

public enum FailureClassifier {
    /// Compiled once. `.anchorsMatchLines` so `^usage:` finds a usage banner
    /// that is not the first line, which is where a CLI usually prints one —
    /// matching the TypeScript side's `/^usage:/im`.
    ///
    /// A pattern that fails to compile is dropped rather than crashing the app:
    /// a research run dying because a diagnostic regex was malformed would be an
    /// absurd way to lose work, and this whole file exists to not lose work.
    private static func compile(_ patterns: [String]) -> [NSRegularExpression] {
        patterns.compactMap {
            try? NSRegularExpression(pattern: $0, options: [.caseInsensitive, .anchorsMatchLines])
        }
    }

    /// Ordered, and the order is load-bearing: `offline` before `capacity`
    /// before `permanent`, because the words overlap. A 429 body routinely
    /// carries an upstream proxy's "unauthorized", and matching `permanent`
    /// first would turn a rate limit — the commonest temporary cause there is —
    /// into a dead run.
    private static let offlinePatterns = compile([
        "\\bENOTFOUND\\b", "\\bEAI_AGAIN\\b", "\\bENETUNREACH\\b", "\\bENETDOWN\\b",
        "\\bEHOSTUNREACH\\b", "no route to host", "network is (unreachable|down)",
        "getaddrinfo", "dns (lookup )?fail", "(you (are|appear) )?offline",
        "no internet connection",
    ])

    private static let capacityPatterns = compile([
        "rate.?limit", "too many requests", "\\bquota\\b", "usage limit",
        "\\boverloaded\\b", "capacity", "try again (later|in \\d)", "resets? (at|in)\\b",
        "insufficient_quota",
    ])

    private static let permanentPatterns = compile([
        "unknown (option|argument|flag|command)", "unrecognized (option|argument)",
        "invalid (api[ _-]?)?key", "\\bunauthori[sz]ed\\b", "authentication (failed|required)",
        "not (signed|logged) in", "model .{0,40}not found", "no such (model|command|file)",
        "permission denied", "^usage:", "refused to (answer|respond|continue)",
        "invalid[_ ]request",
    ])

    private static func matches(_ text: String, _ patterns: [NSRegularExpression]) -> Bool {
        let range = NSRange(text.startIndex..., in: text)
        for pattern in patterns {
            if pattern.firstMatch(in: text, options: [], range: range) != nil { return true }
        }
        return false
    }

    /// An HTTP status is the most reliable signal there is, so it is read first
    /// and nothing below can override it.
    private static func classFromStatus(_ status: Int) -> FailureClass? {
        if status == 429 { return .capacity }
        // Anthropic's 529 and the general "server is full" family. Full clears.
        if status == 529 || status == 503 { return .capacity }
        if status >= 500 { return .transient }
        if status == 401 || status == 403 || status == 404 || status == 400 || status == 422 {
            return .permanent
        }
        return nil
    }

    /// What kind of failure this was. Returns `.transient` when nothing matches
    /// — deliberately, and it is the whole argument of this file.
    public static func classify(_ evidence: FailureEvidence) -> FailureClass {
        if let status = evidence.httpStatus, let fromStatus = classFromStatus(status) {
            return fromStatus
        }

        if let text = evidence.stderr, !text.isEmpty {
            if matches(text, offlinePatterns) { return .offline }
            if matches(text, capacityPatterns) { return .capacity }
            if matches(text, permanentPatterns) { return .permanent }
        }

        // A killed process is temporary — an OOM kill, a closed lid, a parent
        // going away. It is never evidence that the job itself is impossible.
        return .transient
    }
}

// MARK: - Backoff

public enum Backoff {
    /// The ceiling for a 1-based `attempt`, before jitter.
    public static func ceiling(attempt: Int) -> TimeInterval {
        guard attempt >= 1 else { return RunLifecycle.backoffBase }
        // Clamp the exponent so a corrupt attempt counter cannot produce
        // infinity and then a NaN delay downstream.
        let exponent = min(attempt - 1, 40)
        let grown = RunLifecycle.backoffBase * pow(2, Double(exponent))
        return min(RunLifecycle.backoffCap, grown)
    }

    /// Full jitter — a uniform draw in `[0, ceiling]`, not `ceiling ± a bit`.
    ///
    /// Equal-jitter and no-jitter schedules re-synchronise every client that
    /// failed at the same instant, which is how a provider that rate-limited
    /// five panel members at once gets all five back together and limits them
    /// again. The draw is injected so both suites are deterministic.
    public static func delay(attempt: Int, jitter: (TimeInterval) -> TimeInterval) -> TimeInterval {
        let ceiling = self.ceiling(attempt: attempt)
        let drawn = jitter(ceiling)
        guard drawn.isFinite else { return ceiling }
        return max(0, min(ceiling, drawn))
    }
}

// MARK: - The recovery decision

public enum RecoveryAction: Sendable, Equatable {
    case retry(failure: FailureClass, attempt: Int, delay: TimeInterval)
    case park(resumeAt: Date)
    case pause
    case fail(failure: FailureClass, reason: String)

    public var isRetry: Bool { if case .retry = self { return true }; return false }
}

public enum RecoveryGuard {
    /// What to do about a failed attempt.
    ///
    /// ### The money rule, and why it is a branch that does not exist
    ///
    /// The brief asks whether a paid run that dies after the provider accepted
    /// it is ever retried automatically. The macOS run-failed mock answers it:
    /// *"The provider accepted the job, so the estimate committed to the ledger
    /// stands. Retrying starts a new run and a new charge."*
    ///
    /// The blunt reading — "never retry a paid run" — is wrong in its own
    /// expensive direction. A deep-research job runs provider-side for 4–60
    /// minutes and outlives our connection, so reconnecting to WATCH it costs
    /// nothing, and refusing to reconnect abandons a report the user has already
    /// bought. Losing a paid report is as bad as buying two.
    ///
    /// So the discriminator is not "was money spent" but **"would recovery hand
    /// the job over a second time"**:
    ///
    /// - `.awaiting` — the provider has it. Recovery re-polls. Always free.
    /// - `.dispatching` — we do not know whether it landed. Recovery
    ///   re-dispatches, which with spend committed buys a second report.
    ///
    /// That refusal is checked before the class switch, so no cause class added
    /// later can route around it.
    ///
    /// ### Which failures cost an attempt
    ///
    /// Only `.transient`. `.offline` and `.capacity` are bounded by a clock
    /// rather than a counter, and burning a 30-attempt budget on a rate limit is
    /// how a run that would have finished dies at attempt 30 — the exact shape
    /// lifeline measured. The mock is explicit that the internet dropping
    /// *"costs you nothing"*.
    public static func decide(
        failure: FailureClass,
        phase: AttemptPhase,
        spendCommitted: Bool,
        transientAttemptsUsed: Int,
        retryAfter: TimeInterval? = nil,
        now: Date,
        jitter: (TimeInterval) -> TimeInterval
    ) -> RecoveryAction {
        if failure == .permanent {
            return .fail(
                failure: failure,
                reason: "The runner refused this job rather than failing at it. "
                    + "Retrying would refuse again."
            )
        }

        // Offline pauses whatever the phase: pausing re-charges nothing, costs
        // no attempt, and both phases resume correctly on reconnect.
        if failure == .offline { return .pause }

        if failure == .capacity {
            let wait: TimeInterval
            if let named = retryAfter, named.isFinite, named > 0 {
                wait = min(named, RunLifecycle.maxPark)
            } else {
                wait = RunLifecycle.defaultPark
            }
            return .park(resumeAt: now.addingTimeInterval(wait))
        }

        // ── transient ──
        // The money rule, before the attempt budget: "we have already paid for
        // this" outranks "we have attempts left".
        if phase == .dispatching && spendCommitted {
            return .fail(
                failure: failure,
                reason: "The provider accepted this job, so the estimate committed to the ledger "
                    + "stands. Retrying would start a new run and a new charge."
            )
        }

        if transientAttemptsUsed >= RunLifecycle.maxTransientAttempts {
            return .fail(
                failure: failure,
                reason: "Stopped after \(RunLifecycle.maxTransientAttempts) attempts. Every one "
                    + "failed for a reason that usually clears on its own, which is worth saying "
                    + "rather than hiding."
            )
        }

        let attempt = max(1, transientAttemptsUsed)
        return .retry(
            failure: failure,
            attempt: attempt + 1,
            delay: Backoff.delay(attempt: attempt, jitter: jitter)
        )
    }
}

// MARK: - The settle decision

public struct RunMemberView: Sendable, Equatable, Identifiable {
    public let id: String
    /// The mono label the terminal block prints: `gemini`, `claude-cli`.
    public let label: String
    public let state: MemberState
    public let failure: FailureClass?

    public init(id: String, label: String, state: MemberState, failure: FailureClass? = nil) {
        self.id = id
        self.label = label
        self.state = state
        self.failure = failure
    }
}

public struct RunStateDecision: Sendable, Equatable {
    public let state: RunState
    /// Members with no terminal outcome. A non-empty list is what forbids `done`.
    public let unsettled: [String]
    /// Members that failed. Carried even on `done`, so nothing is silently lost.
    public let failed: [String]
    /// Why it did not simply finish. A stated sentence, never a bare code.
    public let reason: String?
}

public enum RunSettler {
    /// The state a run is in, given its members and its circumstances.
    ///
    /// ### The invariant this exists to hold
    ///
    /// > **A run settles as `.done` only when every dispatched member reached a
    /// > terminal outcome.**
    ///
    /// No branch below returns `.done` with a non-empty `unsettled`, and the
    /// test enumerates every member-state combination to prove it. This is the
    /// type-level form of the defect the brief names — *"a run reporting
    /// 'completed' having lost work"* — and lifeline's 646-of-1,054 number is
    /// what it looks like when this rule is a convention rather than a function.
    ///
    /// A run that has lost a member settles `.stalled`, which a person can act
    /// on, rather than `.done`, which tells them there is nothing to act on.
    ///
    /// ### Why a `.done` run may still carry failures
    ///
    /// A five-member panel where one member permanently failed and four produced
    /// findings HAS a report; calling that run failed throws the work away. The
    /// failure is not lost either — it is listed in `failed` and every surface
    /// renders it. Recorded failure is not lost work; an unaccounted member is,
    /// and that is the one this refuses to call done.
    public static func decide(
        members: [RunMemberView],
        cancelledAt: Date?,
        awaitingAnswer: Bool,
        offline: Bool,
        lastProgressAt: Date,
        now: Date
    ) -> RunStateDecision {
        let unsettled = members.filter { !$0.state.isTerminal }.map(\.id)
        let failed = members.filter { $0.state == .failed }.map(\.id)
        let done = members.filter { $0.state == .done }

        // A person stopping a run outranks a member still winding down: they
        // asked, and the answer is not "still running".
        if cancelledAt != nil {
            return RunStateDecision(state: .cancelled, unsettled: unsettled, failed: failed, reason: "Stopped.")
        }

        if unsettled.isEmpty {
            if members.isEmpty {
                return RunStateDecision(
                    state: .failed, unsettled: unsettled, failed: failed,
                    reason: "Nothing was dispatched, so there is nothing to report."
                )
            }
            if done.isEmpty {
                return RunStateDecision(
                    state: .failed, unsettled: unsettled, failed: failed,
                    reason: "Every member failed, so there is no report to merge."
                )
            }
            return RunStateDecision(state: .done, unsettled: unsettled, failed: failed, reason: nil)
        }

        // ── still owed an answer by at least one member ──

        if awaitingAnswer {
            return RunStateDecision(
                state: .awaitingAnswer, unsettled: unsettled, failed: failed,
                reason: "Waiting on an answer. Nothing has spent yet."
            )
        }

        if offline {
            return RunStateDecision(
                state: .paused, unsettled: unsettled, failed: failed,
                reason: "Paused — offline. It resumes on its own when the connection returns."
            )
        }

        let waiting = members.filter { $0.state == .retrying || $0.state == .parked }
        let working = members.filter { $0.state == .running || $0.state == .pending }

        // Stall detection deliberately excludes retrying and parked members. A
        // parked member has a known resume time, so its silence is expected
        // rather than evidence of death — and marking every rate-limited run
        // stalled after fifteen minutes is precisely the "temporary cause
        // treated as fatal" error this whole file is written against.
        if !working.isEmpty, now.timeIntervalSince(lastProgressAt) > RunLifecycle.stallWindow {
            let minutes = Int(RunLifecycle.stallWindow / 60)
            let plural = unsettled.count == 1 ? "" : "s"
            return RunStateDecision(
                state: .stalled, unsettled: unsettled, failed: failed,
                reason: "No forward progress for \(minutes)m — marked stalled. "
                    + "\(unsettled.count) member\(plural) never reported."
            )
        }

        if working.isEmpty && !waiting.isEmpty {
            return RunStateDecision(state: .retrying, unsettled: unsettled, failed: failed, reason: nil)
        }

        return RunStateDecision(state: .running, unsettled: unsettled, failed: failed, reason: nil)
    }
}

// MARK: - Progress, which has no percentage

/// What a live run can honestly report.
///
/// **There is no percentage property and no method that returns one**, and that
/// absence is the design rule made structural — the same technique as
/// `MeterStyle` having no red case. DESIGN.md §5: a 4–60 minute job that fakes a
/// percentage is lying. A type that cannot express the violation costs less than
/// a review that has to keep catching it.
public struct RunProgress: Sendable, Equatable {
    public let elapsed: TimeInterval
    public let running: Int
    public let done: Int
    public let retrying: Int

    public init(elapsed: TimeInterval, running: Int, done: Int, retrying: Int) {
        self.elapsed = elapsed
        self.running = running
        self.done = done
        self.retrying = retrying
    }

    public static func of(members: [RunMemberView], startedAt: Date, now: Date) -> RunProgress {
        RunProgress(
            elapsed: max(0, now.timeIntervalSince(startedAt)),
            running: members.filter { $0.state == .running || $0.state == .pending }.count,
            done: members.filter { $0.state == .done }.count,
            // A parked member draws as retrying: the mock's chip row says
            // `1 retrying` for one that was rate limited, and to a reader
            // "waiting to try again" is one idea, not two.
            retrying: members.filter { $0.state == .retrying || $0.state == .parked }.count
        )
    }
}

public enum Elapsed {
    /// The two forms the mocks use, and they are not interchangeable.
    ///
    ///   `.clock` — `12:04`, the big mono number on the run card and Live Activity
    ///   `.words` — `12m 04s`, the popover's inline `12m 04s elapsed`
    public enum Form: Sendable { case clock, words }

    public static func format(_ interval: TimeInterval, _ form: Form = .clock) -> String {
        let total = max(0, Int(interval.rounded(.down)))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let seconds = total % 60
        func pad(_ n: Int) -> String { String(format: "%02d", n) }

        switch form {
        case .clock:
            return hours > 0 ? "\(hours):\(pad(minutes)):\(pad(seconds))" : "\(minutes):\(pad(seconds))"
        case .words:
            if hours > 0 { return "\(hours)h \(pad(minutes))m" }
            if minutes > 0 { return "\(minutes)m \(pad(seconds))s" }
            return "\(seconds)s"
        }
    }
}

// MARK: - Clarifying questions

public struct ClarifyingQuestion: Sendable, Equatable, Identifiable, Codable {
    public let id: String
    public let runId: String
    /// 1-based. The mocks render `Question 2 of 4`.
    public let ordinal: Int
    public let total: Int
    public let prompt: String
    public let helpText: String?
    /// The engine input this answer becomes — the mock prints *"This becomes
    /// `decisionContext`"* so a person can see what an answer buys.
    public let field: String?
    public let askedAt: Date
    public let answeredAt: Date?
    /// Attribution, not authorisation.
    public let answeredByDeviceId: String?
    public let answer: String?

    public init(
        id: String, runId: String, ordinal: Int, total: Int, prompt: String,
        helpText: String? = nil, field: String? = nil, askedAt: Date,
        answeredAt: Date? = nil, answeredByDeviceId: String? = nil, answer: String? = nil
    ) {
        self.id = id
        self.runId = runId
        self.ordinal = ordinal
        self.total = total
        self.prompt = prompt
        self.helpText = helpText
        self.field = field
        self.askedAt = askedAt
        self.answeredAt = answeredAt
        self.answeredByDeviceId = answeredByDeviceId
        self.answer = answer
    }

    /// `Question 2 of 4` — the nav subtitle on the Mac and the phone.
    public var position: String { "Question \(ordinal) of \(total)" }
}

public struct QuestionDelivery: Sendable, Equatable {
    public let deviceId: String
    public let deviceName: String
    public let isOrigin: Bool

    public init(deviceId: String, deviceName: String, isOrigin: Bool) {
        self.deviceId = deviceId
        self.deviceName = deviceName
        self.isOrigin = isOrigin
    }
}

public enum QuestionRouter {
    public struct Target: Sendable, Equatable {
        public let id: String
        public let name: String
        public let reachable: Bool

        public init(id: String, name: String, reachable: Bool) {
            self.id = id
            self.name = name
            self.reachable = reachable
        }
    }

    /// Where a question goes.
    ///
    /// The brief: *"clarifying questions routed back to whoever started it"*.
    /// The origin leads, and the mock shows the rest as a stated line — *"Also
    /// sent to · iPhone (Luke) · answered there, it continues here"* — so a user
    /// who walked away from the Mac is not the reason a run waits for ever.
    ///
    /// Unreachable devices are dropped from DELIVERY rather than dimmed, which
    /// is the one place this departs from "dimmed, never hidden": that rule is
    /// about a fleet LIST, where an absent row reads as a lost machine. A push
    /// to a machine that is not answering is not a row, it is a message into a
    /// void. The origin is kept even when unreachable, so the delivery record
    /// still says who was asked.
    public static func route(originDeviceId: String, devices: [Target]) -> [QuestionDelivery] {
        let origin = devices.first { $0.id == originDeviceId }
        let others = devices
            .filter { $0.id != originDeviceId && $0.reachable }
            .map { QuestionDelivery(deviceId: $0.id, deviceName: $0.name, isOrigin: false) }

        guard let origin else { return others }
        return [QuestionDelivery(deviceId: origin.id, deviceName: origin.name, isOrigin: true)] + others
    }

    /// `Also sent to · iPhone (Luke) · answered there, it continues here`
    public static func alsoSentTo(_ deliveries: [QuestionDelivery]) -> String? {
        let others = deliveries.filter { !$0.isOrigin }
        guard !others.isEmpty else { return nil }
        let names = others.map(\.deviceName).joined(separator: " · ")
        return "Also sent to · \(names) · answered there, it continues here"
    }
}

// MARK: - Notices

public enum RunNoticeKind: String, Sendable, Equatable, CaseIterable, Codable {
    case question
    case landed
    case failed
    case stalled
}

public struct RunNotice: Sendable, Equatable {
    public let kind: RunNoticeKind
    public let title: String
    public let body: String
}

public enum RunNotices {
    /// The push and local-notification copy, from the iOS mock's own three.
    ///
    /// Written once so the Mac's local notification and the phone's push cannot
    /// drift into saying different things about one event.
    public static func notice(
        kind: RunNoticeKind,
        runTitle: String,
        summary: String? = nil,
        questionPrompt: String? = nil,
        reason: String? = nil
    ) -> RunNotice {
        switch kind {
        case .question:
            let prompt = questionPrompt ?? "A clarifying question is waiting."
            return RunNotice(
                kind: .question,
                title: "One question before I spend",
                body: "\(prompt) Tap to answer — the run is waiting."
            )
        case .landed:
            return RunNotice(
                kind: .landed,
                title: "Report ready — \(runTitle)",
                body: summary ?? "Your report is ready to read."
            )
        case .failed:
            return RunNotice(
                kind: .failed,
                title: "Run failed — \(runTitle)",
                body: reason ?? "It stopped before producing a report."
            )
        case .stalled:
            return RunNotice(
                kind: .stalled,
                title: "Run stalled — \(runTitle)",
                body: reason ?? "No forward progress. Nothing further will happen on its own."
            )
        }
    }
}
