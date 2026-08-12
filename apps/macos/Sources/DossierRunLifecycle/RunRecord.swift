import Foundation
import AppCore
import DossierKit

/// A run's state, rebuilt from its journal.
///
/// This is a CACHE of the journal, never a second source of truth. `replay` is
/// the only way to construct one from history, so a field that no event can
/// produce cannot exist — which is what stops the record and the journal drifting
/// into disagreement about whether a member ever reported.
public struct RunRecord: Equatable, Sendable {
    public var id: String
    public var title: String
    public var summary: String?
    /// The words this run's charge carries, and what they are worth.
    ///
    /// **Kept apart from `summary` above, which is the settlement reason** —
    /// "cancelled after 4 minutes", "complete" — written from the `settled`
    /// event's detail. The two are both one-line strings about a finished run
    /// and they are not the same fact: one says how the run ended, the other
    /// says what the research found. Putting the settlement reason on a spend
    /// row would label every charge with its own epitaph.
    ///
    /// Derived from events like everything else here: `created` sets it
    /// provisional from the question, `titleGenerated` upgrades it, and
    /// `settled` closes it out if no pair ever arrived.
    public var label: RunLabel
    public var question: String
    public var runnerLine: String
    public var targetName: String
    /// Who started it, and therefore who a clarifying question goes back to.
    public var originDeviceId: String
    public var startedAt: Int
    public var finishedAt: Int?
    public var lastProgressAt: Int
    public var cancelledAt: Int?
    public var offline: Bool
    public var members: [Member]
    public var estimateLowCents: Int
    public var estimateHighCents: Int
    /// The depth this run was started at, when its journal recorded one. Nil for
    /// a run journalled before the field existed.
    public var tier: RunTier?
    /// Cents actually committed to the ledger. Charged at the band's HIGH end.
    public var committedCents: Int
    public var openQuestion: StatusSnapshot.RunQuestion?
    public var lines: [StatusSnapshot.RunLine]
    public var lastSeq: Int
    /// Why this run was refused before it spent anything, when it was.
    ///
    /// Replayed from the `memberFailed` event that carried it, so it is derived
    /// from the journal like everything else on this type — a field no event can
    /// produce cannot exist here, which is what stops the record and the journal
    /// disagreeing.
    public var refusal: RunRefusal?

    public struct Member: Equatable, Sendable, Identifiable {
        public var id: String
        public var label: String
        public var state: MemberState
        public var failure: FailureClass?
        /// Transient attempts consumed. Renders as `attempt 2 of 30`.
        public var attempt: Int
        public var resumeAt: Int?
        /// True once a **non-zero** estimate is reserved against this member.
        ///
        /// It feeds exactly one decision — `RecoveryGuard`'s money rule — and that
        /// rule's question is *"would recovery hand this job over a second time
        /// at a cost"*. A `$0` reservation answers no, so it must not latch this.
        ///
        /// The distinction is load-bearing rather than pedantic. Every runner
        /// this Mac can currently spawn is a CLI, and a subscription CLI commits
        /// zero. Latching on any commitment at all would make the next transient
        /// crash of a **free** runner hard-fail with *"the estimate committed to
        /// the ledger stands"* — deleting the 30-attempt recovery budget for runs
        /// where nothing was ever at stake, which is the exact failure class this
        /// whole feature area exists to prevent.
        public var spendCommitted: Bool
        /// This member's **open** reservation: what has been committed and not
        /// released. Zero for a free runner, and zero again after a release.
        public var committedCents: Int
        /// When the open reservation was taken. The period a commitment belongs
        /// to is decided by when the money moved, not by when the run started —
        /// a run begun at 23:59 on the last of the month commits into the next.
        public var committedAt: Int?
        /// True once this member reached `running`, and never false again.
        ///
        /// The settlement discriminator. A member that never got a child never
        /// spent anything, so its reservation is released; one that did keeps it,
        /// because we cannot prove nothing was spent and the mock is explicit
        /// that a failed or cancelled run keeps its committed cost.
        public var everDispatched: Bool
        public var detail: String

        public init(
            id: String, label: String, state: MemberState = .pending,
            failure: FailureClass? = nil, attempt: Int = 0, resumeAt: Int? = nil,
            spendCommitted: Bool = false, committedCents: Int = 0,
            committedAt: Int? = nil, everDispatched: Bool = false, detail: String = ""
        ) {
            self.id = id
            self.label = label
            self.state = state
            self.failure = failure
            self.attempt = attempt
            self.resumeAt = resumeAt
            self.spendCommitted = spendCommitted
            self.committedCents = committedCents
            self.committedAt = committedAt
            self.everDispatched = everDispatched
            self.detail = detail
        }

        public var view: RunMemberView {
            RunMemberView(id: id, label: label, state: state, failure: failure)
        }
    }

    public init(
        id: String, title: String = "Untitled run", summary: String? = nil,
        question: String = "", runnerLine: String = "", targetName: String = "",
        originDeviceId: String = "", startedAt: Int = 0, finishedAt: Int? = nil,
        lastProgressAt: Int = 0, cancelledAt: Int? = nil, offline: Bool = false,
        members: [Member] = [], estimateLowCents: Int = 0, estimateHighCents: Int = 0,
        tier: RunTier? = nil,
        committedCents: Int = 0, openQuestion: StatusSnapshot.RunQuestion? = nil,
        lines: [StatusSnapshot.RunLine] = [], lastSeq: Int = 0,
        refusal: RunRefusal? = nil,
        label: RunLabel? = nil
    ) {
        self.id = id
        self.title = title
        self.summary = summary
        // Defaults to the title it was given, held provisionally. A record can
        // be built directly in a test, and a label is required — so the default
        // is the honest one rather than an empty that the schema would refuse.
        self.label = label ?? RunLabel(
            title: title.isEmpty ? RunLabelText.untitledRun : title,
            summary: RunLabelText.provisionalSummary,
            provenance: .provisional
        )
        self.question = question
        self.runnerLine = runnerLine
        self.targetName = targetName
        self.originDeviceId = originDeviceId
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.lastProgressAt = lastProgressAt
        self.cancelledAt = cancelledAt
        self.offline = offline
        self.members = members
        self.estimateLowCents = estimateLowCents
        self.estimateHighCents = estimateHighCents
        self.tier = tier
        self.committedCents = committedCents
        self.openQuestion = openQuestion
        self.lines = lines
        self.lastSeq = lastSeq
        self.refusal = refusal
    }

    /// How many terminal-block lines a record keeps.
    ///
    /// A 60-minute panel run emits thousands of progress events, and every one
    /// of them would otherwise ride into `status.json`, which the shell re-reads
    /// on a timer. The journal keeps all of them; the projection keeps the tail
    /// the block can actually show.
    public static let maxLines = 200

    /// The state this run is in. Delegates to the shared settler — there is no
    /// second opinion about when a run is done.
    public func decision(now: Int) -> RunStateDecision {
        RunSettler.decide(
            members: members.map(\.view),
            cancelledAt: cancelledAt.map(Self.date),
            awaitingAnswer: openQuestion != nil,
            offline: offline,
            lastProgressAt: Self.date(lastProgressAt),
            now: Self.date(now)
        )
    }

    private static func date(_ millis: Int) -> Date {
        Date(timeIntervalSince1970: Double(millis) / 1000)
    }
}

// MARK: - Replay

public extension RunRecord {
    /// Rebuilds a run from its events.
    ///
    /// Deliberately total: an event referring to a member that was never added
    /// is ignored rather than throwing, because a journal that cannot be replayed
    /// is a run that has to be abandoned — the outcome the whole feature exists
    /// to avoid. Anything genuinely wrong with the file is reported by
    /// `JournalIntegrity` instead, which is a fact about the file rather than a
    /// reason to lose the work.
    static func replay(
        id: String,
        events: [RunEvent],
        offsetSeconds: Int = TimeZone.current.secondsFromGMT()
    ) -> RunRecord {
        var record = RunRecord(id: id)
        var indexOf: [String: Int] = [:]

        func touch(_ at: Int) {
            record.lastProgressAt = max(record.lastProgressAt, at)
        }

        func line(_ event: RunEvent, tone: StatusSnapshot.RunLine.LineTone) {
            record.lines.append(StatusSnapshot.RunLine(
                id: "\(id)-\(event.seq)",
                at: Self.clock(event.at, offsetSeconds: offsetSeconds),
                member: event.memberId ?? "",
                tone: tone,
                text: event.detail
            ))
            if record.lines.count > maxLines {
                record.lines.removeFirst(record.lines.count - maxLines)
            }
        }

        for event in events {
            record.lastSeq = max(record.lastSeq, event.seq)

            switch event.kind {
            case .created:
                record.startedAt = event.at
                record.lastProgressAt = event.at
                if let meta = event.meta {
                    record.title = meta.title
                    record.question = meta.question
                    // Quoted, not generated. `labelFromQuestion`'s Swift twin
                    // derives it from the question rather than trusting the
                    // meta title to already be a sentence, so a run created by
                    // any producer starts from the same honest words.
                    record.label = RunLabelFactory.fromQuestion(
                        meta.question.isEmpty ? meta.title : meta.question
                    )
                    record.runnerLine = meta.runnerLine
                    record.targetName = meta.targetName
                    record.originDeviceId = meta.originDeviceId
                    record.estimateLowCents = meta.estimateLowCents
                    record.estimateHighCents = meta.estimateHighCents
                    record.tier = meta.tier.flatMap(RunTier.init(rawValue:))
                }
                line(event, tone: .warn)

            case .memberAdded:
                guard let memberId = event.memberId else { break }
                if indexOf[memberId] == nil {
                    indexOf[memberId] = record.members.count
                    record.members.append(Member(id: memberId, label: event.detail))
                }
                touch(event.at)

            case .spendCommitted:
                let cents = event.cents ?? 0
                record.committedCents += cents
                if let memberId = event.memberId, let i = indexOf[memberId] {
                    record.members[i].committedCents += cents
                    record.members[i].committedAt = event.at
                    // A latch, and only on money that actually exists. See the
                    // field's own doc: a $0 reservation must not disarm the
                    // 30-attempt recovery budget for a free runner.
                    record.members[i].spendCommitted =
                        record.members[i].spendCommitted || cents > 0
                }
                touch(event.at)
                line(event, tone: .warn)

            case .spendReleased:
                let cents = event.cents ?? 0
                record.committedCents -= cents
                if let memberId = event.memberId, let i = indexOf[memberId] {
                    record.members[i].committedCents -= cents
                    // `spendCommitted` is deliberately NOT cleared. It records
                    // that money was once at stake for this member, and a
                    // release only ever happens where no child existed — at
                    // which point the member is failing anyway and the money
                    // rule has nothing left to decide. Clearing it would let a
                    // re-dispatch path treat a released member as never-charged,
                    // which is the direction that buys a second report.
                    record.members[i].committedAt = nil
                }
                touch(event.at)
                line(event, tone: .warn)

            case .memberDispatched:
                if let memberId = event.memberId, let i = indexOf[memberId] {
                    record.members[i].state = .running
                    record.members[i].resumeAt = nil
                    record.members[i].detail = event.detail
                    record.members[i].everDispatched = true
                }
                touch(event.at)
                line(event, tone: .good)

            case .memberProgress:
                if let memberId = event.memberId, let i = indexOf[memberId] {
                    record.members[i].detail = event.detail
                }
                touch(event.at)
                line(event, tone: .plain)

            case .memberDone:
                if let memberId = event.memberId, let i = indexOf[memberId] {
                    record.members[i].state = .done
                    record.members[i].resumeAt = nil
                    record.members[i].detail = event.detail
                }
                touch(event.at)
                line(event, tone: .good)

            case .memberFailed:
                if let memberId = event.memberId, let i = indexOf[memberId] {
                    record.members[i].state = .failed
                    record.members[i].failure = event.failure.flatMap(FailureClass.init(rawValue:))
                    record.members[i].resumeAt = nil
                    record.members[i].detail = event.detail
                }
                // The last refusal wins, and a later failure that carries none
                // does not erase it: a run with one member is refused once, and
                // a run whose member was refused and then failed for a second
                // reason still has the refusal as the thing a person can act on.
                if let refusal = event.refusal { record.refusal = refusal }
                touch(event.at)
                line(event, tone: .bad)

            case .memberRetrying:
                if let memberId = event.memberId, let i = indexOf[memberId] {
                    record.members[i].state = .retrying
                    record.members[i].attempt = event.attempt ?? record.members[i].attempt + 1
                    // The backoff deadline. Without it a retrying member has no
                    // resume time, and the tick — which only re-dispatches once
                    // `resumeAt` has passed — would never pick it up again. A
                    // retry that never retries is indistinguishable from a lost
                    // member, which is the failure this whole feature is about.
                    record.members[i].resumeAt = event.resumeAt
                    record.members[i].detail = event.detail
                }
                touch(event.at)
                line(event, tone: .bad)

            case .memberParked:
                if let memberId = event.memberId, let i = indexOf[memberId] {
                    record.members[i].state = .parked
                    record.members[i].resumeAt = event.resumeAt
                    record.members[i].detail = event.detail
                }
                touch(event.at)
                line(event, tone: .bad)

            case .questionAsked:
                // The prompt is the detail; ordinal/total ride in attempt/cents
                // rather than as their own keys, because the event shape is one
                // struct for every kind and a per-kind payload would need a
                // discriminated union across a process boundary.
                record.openQuestion = StatusSnapshot.RunQuestion(
                    id: event.memberId ?? "q",
                    ordinal: event.attempt ?? 1,
                    total: event.cents ?? 1,
                    prompt: event.detail
                )
                touch(event.at)

            case .questionAnswered:
                record.openQuestion = nil
                touch(event.at)

            case .paused:
                record.offline = true
                line(event, tone: .warn)

            case .resumed:
                record.offline = false
                touch(event.at)
                line(event, tone: .warn)

            case .cancelled:
                record.cancelledAt = event.at
                line(event, tone: .warn)

            case .settled:
                record.finishedAt = event.at
                if !event.detail.isEmpty { record.summary = event.detail }
                // Close out the promise. `provisional` says a summary is
                // coming; once the run is settled, either it arrived or it
                // never will, and a row that keeps saying "pending" for ever is
                // the unlabelled debit this feature exists to abolish in a
                // politer hat.
                //
                // The reason is derived from what actually happened rather than
                // guessed. No member ever reached `done`, so there is certainly
                // no report — that is a stronger and more useful statement than
                // "the title could not be generated", which would imply a
                // report and an attempt that never existed.
                record.label = RunLabelFactory.resolveSettled(
                    record.label,
                    reason: record.members.contains { $0.state == .done }
                        ? .generationFailed
                        : .noReport
                )
                line(event, tone: .warn)

            case .titleGenerated:
                // Carried, never produced. The provenance is decided by
                // `applyGeneratedPair` rather than by the event, so a blank or
                // missing pair becomes a stated `unavailable` instead of a
                // `generated` label with nothing in it.
                record.label = RunLabelFactory.applyGeneratedPair(
                    record.label,
                    title: event.generated?.title ?? "",
                    summary: event.generated?.summary ?? ""
                )
                // The rendered title follows the label, which is what makes the
                // swap legible as the same row rather than as a new one.
                if record.label.provenance == .generated { record.title = record.label.title }
                touch(event.at)
                line(event, tone: .good)
            }
        }

        return record
    }

    /// `14:09:02` — the terminal block's mono timestamp, in a stated zone.
    ///
    /// Hand-built from arithmetic rather than `DateFormatter`, and the offset is
    /// a PARAMETER rather than read inside: the block is read by a person, so it
    /// must be their wall clock, but a function that reads the ambient zone
    /// silently makes every test that touches it depend on where it runs. Both
    /// properties are wanted, so the caller supplies the zone and the default is
    /// the machine's own.
    static func clock(_ millis: Int, offsetSeconds: Int = TimeZone.current.secondsFromGMT()) -> String {
        let seconds = millis / 1000 + offsetSeconds
        let dayseconds = ((seconds % 86_400) + 86_400) % 86_400
        let h = dayseconds / 3600
        let m = (dayseconds % 3600) / 60
        let s = dayseconds % 60
        return String(format: "%02d:%02d:%02d", h, m, s)
    }
}
