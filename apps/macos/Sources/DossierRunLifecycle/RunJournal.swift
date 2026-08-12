import Foundation
import AppCore

/// Where the run store keeps a run.
///
/// `~/.dossier/runs/<runId>/journal.jsonl` and `run.json`. The directory is named
/// in `ShellPaths` only so `RunStoreBoundary` can assert the shell never resolves
/// into it; this is the type that actually reaches inside.
public struct RunStorePaths: Sendable, Equatable {
    public let shell: ShellPaths

    public init(shell: ShellPaths = .default()) { self.shell = shell }

    public var root: URL { shell.runStoreDirectory }

    /// A run id is used as a path component, so it is constrained rather than
    /// trusted: a run id arriving over the wire with `../` in it would otherwise
    /// write a journal outside the store (CP §4 A03).
    public static func isWellFormedRunId(_ id: String) -> Bool {
        guard !id.isEmpty, id.count <= 128 else { return false }
        return id.allSatisfy { $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }
    }

    public func directory(for runId: String) -> URL? {
        guard Self.isWellFormedRunId(runId) else { return nil }
        return root.appendingPathComponent(runId, isDirectory: true)
    }

    public func journal(for runId: String) -> URL? {
        directory(for: runId)?.appendingPathComponent("journal.jsonl", isDirectory: false)
    }

    public func record(for runId: String) -> URL? {
        directory(for: runId)?.appendingPathComponent("run.json", isDirectory: false)
    }
}

// MARK: - Events

/// One thing that happened to a run.
///
/// The journal is the truth and `run.json` is a cache of it, so every event
/// carries everything needed to rebuild state without consulting anything else.
public struct RunEvent: Codable, Equatable, Sendable {
    /// Monotonic within a run, starting at 1. A gap means a lost append.
    public var seq: Int
    /// Epoch millis, matching the status file's clock.
    public var at: Int
    public var kind: Kind
    /// Which panel member, when the event is about one.
    public var memberId: String?
    /// The mono text the terminal block prints for this line.
    public var detail: String
    public var failure: String?
    public var attempt: Int?
    public var resumeAt: Int?
    /// Cents committed at this event. Present only on `spendCommitted`.
    public var cents: Int?
    /// Why this run was refused before it spent anything.
    ///
    /// Present only on the `memberFailed` event of a **spend** refusal, and
    /// Optional so every journal written before this field replays unchanged.
    /// It rides on that event rather than in a second file for `meta`'s reason:
    /// a run has one durable source, and there is no window in which a refusal
    /// exists without the failure it explains.
    public var refusal: RunRefusal?
    /// Set once, on `created`. The parts of a run that never change.
    ///
    /// Immutable metadata rides in the creating event rather than in a second
    /// file, so a run has exactly one durable source and there is no window in
    /// which a journal exists without the record of what it is for.
    public var meta: RunMeta?

    /// The generated pair, on `titleGenerated`. Optional so every journal
    /// written before this field existed replays unchanged.
    public var generated: GeneratedPair?

    /// A title and one-line summary a model actually wrote.
    ///
    /// **It deliberately carries no provenance.** An event that could name its
    /// own provenance could claim `generated` for a pair nobody generated, and
    /// the provenance that means "a model really wrote this" is the one a bug
    /// must not be able to forge. Replay decides the provenance by passing this
    /// through `RunLabelFactory.applyGeneratedPair`, which is the only route to
    /// `.generated` in either language.
    ///
    /// A blank or absent field is not an error: it is how a producer records
    /// that generation ran and failed, and it resolves to `.unavailable` with
    /// the sentence that says so.
    public struct GeneratedPair: Codable, Equatable, Sendable {
        public var title: String
        public var summary: String

        public init(title: String, summary: String) {
            self.title = title
            self.summary = summary
        }
    }

    /// What a run IS, fixed at creation.
    public struct RunMeta: Codable, Equatable, Sendable {
        public var title: String
        public var question: String
        /// The mono detail line: `panel · gemini max + 4 free CLIs`.
        public var runnerLine: String
        public var targetName: String
        /// Who started it, and therefore who a clarifying question goes back to.
        public var originDeviceId: String
        /// Costs are bands. Both ends are stored; nothing collapses them.
        public var estimateLowCents: Int
        public var estimateHighCents: Int
        /// The depth this run was started at — `fast` or `max`.
        ///
        /// Recorded so the band can be **recomputed** per member at dispatch time
        /// through the same `ResearchEstimate` call the composer's card made,
        /// rather than parsed back out of `runnerLine` (`"claude-cli · fast"`) or
        /// taken from the run-level estimate, which is the whole run's worst case
        /// and only accidentally equals one member's while there is one member.
        ///
        /// **Optional so older journals still replay.** Swift's synthesised
        /// decoder uses `decodeIfPresent` for an Optional and `decode` for
        /// everything else, so a non-optional here — even with a default — would
        /// throw on every run journalled before this field existed, and a run
        /// whose history cannot be read is a run that has to be abandoned.
        public var tier: String?

        public init(
            title: String, question: String, runnerLine: String, targetName: String,
            originDeviceId: String, estimateLowCents: Int, estimateHighCents: Int,
            tier: String? = nil
        ) {
            self.title = title
            self.question = question
            self.runnerLine = runnerLine
            self.targetName = targetName
            self.originDeviceId = originDeviceId
            self.estimateLowCents = estimateLowCents
            self.estimateHighCents = estimateHighCents
            self.tier = tier
        }
    }

    public init(
        seq: Int, at: Int, kind: Kind, memberId: String? = nil, detail: String = "",
        failure: String? = nil, attempt: Int? = nil, resumeAt: Int? = nil, cents: Int? = nil,
        refusal: RunRefusal? = nil,
        meta: RunMeta? = nil,
        generated: GeneratedPair? = nil
    ) {
        self.seq = seq
        self.at = at
        self.kind = kind
        self.memberId = memberId
        self.detail = detail
        self.failure = failure
        self.attempt = attempt
        self.resumeAt = resumeAt
        self.cents = cents
        self.refusal = refusal
        self.meta = meta
        self.generated = generated
    }

    public enum Kind: String, Codable, Equatable, Sendable, CaseIterable {
        case created
        case memberAdded
        /// The provider accepted the job and the estimate is on the ledger. This
        /// is the event that makes a re-dispatch cost money, so it is recorded
        /// BEFORE the dispatch it describes rather than after — see `RunJournal`.
        case spendCommitted
        /// A reservation was given back, because the dispatch it authorised never
        /// happened. Only ever written for a member that never reached `running`:
        /// a run that executed and then failed keeps its estimate, which the
        /// macOS mock states twice.
        case spendReleased
        case memberDispatched
        case memberProgress
        case memberDone
        case memberFailed
        case memberRetrying
        case memberParked
        case questionAsked
        case questionAnswered
        case paused
        case resumed
        case cancelled
        case settled
        /// A generated title and one-line summary arrived for this run.
        ///
        /// `DOS-run-host` §3.9 predicted this event by name: the provisional
        /// title *"is quoted, not generated"*, and *"a later `titleGenerated`
        /// event overwrites it through the same replay path that sets it now"*.
        ///
        /// The pair is **carried, never produced here.** Nothing in the app
        /// calls a model — the engine already generates and already meters this
        /// (`reserveUtilitySpend("title:<runId>")`), and a second call on the
        /// client would be the silent provider-key charge the budget work
        /// exists to prevent.
        case titleGenerated
    }

    /// Unknown kinds decode to `.memberProgress` rather than throwing, so a
    /// journal written by a newer build still replays. A run whose history
    /// cannot be read is a run that has to be abandoned, which is the outcome
    /// this whole feature exists to avoid.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seq = try c.decode(Int.self, forKey: .seq)
        at = try c.decode(Int.self, forKey: .at)
        let rawKind = try c.decode(String.self, forKey: .kind)
        kind = Kind(rawValue: rawKind) ?? .memberProgress
        memberId = try c.decodeIfPresent(String.self, forKey: .memberId)
        detail = try c.decodeIfPresent(String.self, forKey: .detail) ?? ""
        failure = try c.decodeIfPresent(String.self, forKey: .failure)
        attempt = try c.decodeIfPresent(Int.self, forKey: .attempt)
        resumeAt = try c.decodeIfPresent(Int.self, forKey: .resumeAt)
        cents = try c.decodeIfPresent(Int.self, forKey: .cents)
        meta = try c.decodeIfPresent(RunMeta.self, forKey: .meta)
        // Decoded explicitly. A stored property this hand-written decoder does
        // not read is silently always nil — the event survives the round trip
        // with its payload gone, which is worse than failing to parse, because
        // the run replays and simply forgets. `RunEventCodingTests` pins it.
        //
        // `refusal` is the field that proved the warning true. It was written by
        // `RunEngine`, encoded by the synthesised `encode(to:)`, and never read
        // back — so a budget refusal vanished on restart while the JSON on disk
        // held it all along. The encoder is synthesised and this decoder is not,
        // and that asymmetry is the whole defect class:
        // `testEveryStoredPropertyOfARunEventIsDecoded` now fails the moment a
        // new stored property is added without a line here.
        refusal = try c.decodeIfPresent(RunRefusal.self, forKey: .refusal)
        generated = try c.decodeIfPresent(GeneratedPair.self, forKey: .generated)
    }
}

// MARK: - Reading

/// What a replay found, beyond the events themselves.
public enum JournalIntegrity: Equatable, Sendable {
    case clean
    /// The final line was incomplete — the shape a crash mid-append leaves. The
    /// events before it are sound and the run resumes from them.
    case truncatedTail
    /// A line in the MIDDLE failed to parse, which no crash produces. Real
    /// corruption, reported rather than skipped: silently dropping a middle line
    /// would rebuild a run that never happened.
    case corrupt(line: Int)
    /// Sequence numbers are not contiguous. An append was lost.
    case gap(afterSeq: Int)

    public var isSound: Bool {
        self == .clean || self == .truncatedTail
    }
}

public struct JournalLoad: Equatable, Sendable {
    public let events: [RunEvent]
    public let integrity: JournalIntegrity

    public init(events: [RunEvent], integrity: JournalIntegrity) {
        self.events = events
        self.integrity = integrity
    }
}

// MARK: - The journal

/// The append-only record of everything that happened to a run.
///
/// ## Why this exists rather than a single mutable `run.json`
///
/// The brief's defect is *"a run reporting 'completed' having lost work"*. A
/// mutable state file cannot detect that: it says what it was last told, and a
/// process that died before writing leaves a file claiming the previous state
/// for ever. An append-only journal can — every dispatch is recorded before it
/// happens, so a member with a `memberDispatched` and no terminal event is
/// visibly unaccounted for, and `RunSettler` refuses to call that run done.
///
/// ## The ordering rule
///
/// **Append, then act.** CP §6.14: never fire the irreversible side-effect
/// before the marker can be persisted. Applied here that means `spendCommitted`
/// is written BEFORE the dispatch it authorises. Writing it after would leave
/// the one state that costs real money — provider accepted, we have no record —
/// reachable by any crash in between, and `RecoveryGuard` would then re-dispatch
/// and buy a second report.
///
/// The cost of that ordering is the opposite error: a crash between the append
/// and a dispatch that never happened leaves a committed estimate against a run
/// that did nothing. That is a reconcilable bookkeeping entry. The other way
/// round is an unreconcilable charge, so the asymmetry is deliberate.
public struct RunJournal: Sendable {
    private let paths: RunStorePaths

    public init(paths: RunStorePaths = RunStorePaths()) {
        self.paths = paths
    }

    public enum JournalError: Error, Equatable {
        case badRunId(String)
        case couldNotCreateDirectory(String)
        case couldNotAppend(String)
    }

    /// Appends one event. Each event is exactly one line, so a crash can only
    /// ever truncate the last one.
    public func append(_ event: RunEvent, runId: String) throws {
        guard let directory = paths.directory(for: runId),
              let file = paths.journal(for: runId) else {
            throw JournalError.badRunId(runId)
        }

        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        } catch {
            throw JournalError.couldNotCreateDirectory(error.localizedDescription)
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard var data = try? encoder.encode(event) else {
            throw JournalError.couldNotAppend("event \(event.seq) would not encode")
        }
        data.append(0x0A)  // \n

        if !FileManager.default.fileExists(atPath: file.path) {
            do {
                try data.write(to: file, options: .atomic)
                return
            } catch {
                throw JournalError.couldNotAppend(error.localizedDescription)
            }
        }

        do {
            let handle = try FileHandle(forWritingTo: file)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
            // fsync: without it the append sits in the page cache and a power
            // loss takes it, which turns "we recorded the commitment" into a
            // claim rather than a fact. The whole ordering argument above rests
            // on this call.
            try handle.synchronize()
        } catch {
            throw JournalError.couldNotAppend(error.localizedDescription)
        }
    }

    /// Replays a run's whole history.
    ///
    /// A missing journal is an empty clean load, not an error: a run that has
    /// never been written is the normal first state, and throwing here would
    /// make the engine's start path a failure path.
    public func load(runId: String) -> JournalLoad {
        guard let file = paths.journal(for: runId),
              let data = try? Data(contentsOf: file) else {
            return JournalLoad(events: [], integrity: .clean)
        }
        return Self.replay(data)
    }

    /// Split out so replay is testable with no filesystem at all.
    public static func replay(_ data: Data) -> JournalLoad {
        guard let text = String(data: data, encoding: .utf8) else {
            return JournalLoad(events: [], integrity: .corrupt(line: 0))
        }

        // A trailing newline produces a final empty component; that is a
        // COMPLETE file, not a truncated one, so it is dropped before the
        // torn-tail test rather than counted as a bad line.
        var lines = text.components(separatedBy: "\n")
        var endedWithNewline = false
        if lines.last == "" {
            lines.removeLast()
            endedWithNewline = true
        }

        let decoder = JSONDecoder()
        var events: [RunEvent] = []
        var integrity: JournalIntegrity = .clean

        for (index, line) in lines.enumerated() {
            if line.isEmpty { continue }
            guard let lineData = line.data(using: .utf8),
                  let event = try? decoder.decode(RunEvent.self, from: lineData) else {
                let isLast = index == lines.count - 1
                if isLast && !endedWithNewline {
                    // The shape a crash mid-append leaves. Everything before it
                    // is sound and the run resumes from there.
                    integrity = .truncatedTail
                    break
                }
                // A bad line with sound lines after it is not a crash; no
                // interrupted append can produce one. Report it rather than
                // skipping, because a replay that quietly omits a middle event
                // rebuilds a run that never happened.
                return JournalLoad(events: events, integrity: .corrupt(line: index + 1))
            }
            events.append(event)
        }

        if integrity == .clean {
            for (index, event) in events.enumerated() where event.seq != index + 1 {
                return JournalLoad(events: events, integrity: .gap(afterSeq: index))
            }
        }

        return JournalLoad(events: events, integrity: integrity)
    }

    /// Every run id in the store, so a restarted engine can find work it left.
    public func knownRunIds() -> [String] {
        let contents = (try? FileManager.default.contentsOfDirectory(
            at: paths.root, includingPropertiesForKeys: nil
        )) ?? []
        return contents
            .map(\.lastPathComponent)
            .filter(RunStorePaths.isWellFormedRunId)
            .sorted()
    }
}
