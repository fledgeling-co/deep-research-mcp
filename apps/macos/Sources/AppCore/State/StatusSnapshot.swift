import Foundation

/// The shell's view of what the working part of the system is doing.
///
/// **This is a contract, not an internal type.** `DOS-run-lifecycle`,
/// `DOS-keys-budgets` and `DOS-pairing` write this file; the shell only ever reads
/// it. The shape is versioned from its first commit and decoding ignores unknown
/// keys, so a sibling feature can add a field without breaking the shell.
///
/// The pattern is lifted from `~/Dev/claude-lifeline`, which solves a structurally
/// identical problem: its menubar app reads `~/.lifeline/status.json` (written
/// atomically by the daemon) and writes intent files the daemon consumes on its
/// next tick, so a wedged or force-quit UI cannot corrupt the work.
public struct StatusSnapshot: Codable, Equatable, Sendable {
    /// Bumped only for a breaking change. An unrecognised version decodes to
    /// `.empty` with `LoadOutcome.unsupportedVersion` rather than throwing.
    public static let currentVersion = 1

    public var version: Int
    /// Milliseconds since the epoch, matching lifeline's `updatedAt`.
    public var updatedAt: Int
    public var online: Bool
    public var machine: Machine
    public var runs: [Run]
    public var budgets: [Budget]
    public var fleet: Fleet
    public var spendThisMonth: Spend?
    public var attention: [Attention]

    public init(
        version: Int = StatusSnapshot.currentVersion,
        updatedAt: Int = 0,
        online: Bool = true,
        machine: Machine = .unknown,
        runs: [Run] = [],
        budgets: [Budget] = [],
        fleet: Fleet = .empty,
        spendThisMonth: Spend? = nil,
        attention: [Attention] = []
    ) {
        self.version = version
        self.updatedAt = updatedAt
        self.online = online
        self.machine = machine
        self.runs = runs
        self.budgets = budgets
        self.fleet = fleet
        self.spendThisMonth = spendThisMonth
        self.attention = attention
    }

    // MARK: - Nested shapes

    public struct Machine: Codable, Equatable, Sendable {
        public var id: String
        public var name: String
        /// Whether this Mac holds at least one provider key. Drives the popover's
        /// Keyed / Not keyed chip.
        public var keyed: Bool

        public init(id: String, name: String, keyed: Bool) {
            self.id = id
            self.name = name
            self.keyed = keyed
        }

        /// What a machine looks like before `DOS-keys-budgets` has written anything.
        public static let unknown = Machine(id: "", name: "This Mac", keyed: false)
    }

    public struct Run: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// The AI-generated title. APPS-00: a run must carry a human label from the
        /// moment it costs anything, because the ledger row is labelled with it.
        public var title: String
        /// Mono detail line: `"gemini · max"`, `"free panel · 4 CLIs"`.
        public var runner: String
        public var startedAt: Int
        /// Set once the run settles. The popover's idle variant needs it for its
        /// "Last finished 41 minutes ago" line, which is why it is in the contract
        /// rather than derived — only the writer knows when a run actually landed.
        public var finishedAt: Int?
        public var state: RunState
        public var costLow: Decimal?
        public var costHigh: Decimal?
        public var running: Int
        public var done: Int
        public var retrying: Int
        /// The dark terminal block's lines, already formatted by the writer.
        ///
        /// They live here because the shell has no other source for them: the
        /// journal is inside the run store, and `RunStoreBoundary` forbids the
        /// shell from resolving into it. A view that reached for the journal
        /// directly would be the exact coupling that file exists to prevent.
        public var lines: [RunLine]
        /// The open clarifying question, when the run is waiting on one.
        public var question: RunQuestion?
        /// Why it did not simply finish. Rendered verbatim — a stated sentence,
        /// never a code the surface has to translate.
        public var reason: String?

        public init(
            id: String, title: String, runner: String, startedAt: Int,
            finishedAt: Int? = nil,
            state: RunState, costLow: Decimal? = nil, costHigh: Decimal? = nil,
            running: Int = 0, done: Int = 0, retrying: Int = 0,
            lines: [RunLine] = [], question: RunQuestion? = nil, reason: String? = nil
        ) {
            self.id = id
            self.title = title
            self.runner = runner
            self.startedAt = startedAt
            self.finishedAt = finishedAt
            self.state = state
            self.costLow = costLow
            self.costHigh = costHigh
            self.running = running
            self.done = done
            self.retrying = retrying
            self.lines = lines
            self.question = question
            self.reason = reason
        }

        /// Decoded field by field so a status file written by an OLDER build —
        /// one with no `lines`, no `question`, no `reason` — still decodes.
        ///
        /// The synthesised decoder would throw on the first missing key, and a
        /// throw here costs the whole snapshot: `StatusReader` degrades a decode
        /// failure to `.empty`, so one unreadable run would blank the budgets,
        /// the fleet and the spend as well. Losing everything because one field
        /// was added later is precisely the failure shape this feature exists to
        /// prevent, in miniature.
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            title = try c.decode(String.self, forKey: .title)
            runner = try c.decode(String.self, forKey: .runner)
            startedAt = try c.decode(Int.self, forKey: .startedAt)
            finishedAt = try c.decodeIfPresent(Int.self, forKey: .finishedAt)
            state = try c.decode(RunState.self, forKey: .state)
            costLow = try c.decodeIfPresent(Decimal.self, forKey: .costLow)
            costHigh = try c.decodeIfPresent(Decimal.self, forKey: .costHigh)
            running = try c.decodeIfPresent(Int.self, forKey: .running) ?? 0
            done = try c.decodeIfPresent(Int.self, forKey: .done) ?? 0
            retrying = try c.decodeIfPresent(Int.self, forKey: .retrying) ?? 0
            lines = try c.decodeIfPresent([RunLine].self, forKey: .lines) ?? []
            question = try c.decodeIfPresent(RunQuestion.self, forKey: .question)
            reason = try c.decodeIfPresent(String.self, forKey: .reason)
        }

        /// Costs are estimate bands, never quotes: a run with no band is free, and
        /// there is no code path that turns a band into a single number.
        public var costBand: CostBand {
            guard let low = costLow, let high = costHigh, high > 0 else { return .free }
            return .estimate(low: low, high: high)
        }

        public func progress(now: Date) -> RunProgress {
            let started = Date(timeIntervalSince1970: Double(startedAt) / 1000)
            return RunProgress(
                elapsed: max(0, now.timeIntervalSince(started)),
                running: running, done: done, retrying: retrying
            )
        }

        /// Live means "draw it in the Running list and breathe the menu bar".
        ///
        /// Deliberately NARROWER than `DossierKit.RunState.isLive`, which asks
        /// "may this progress without a person" and therefore counts `paused`.
        /// The two answers differ because the questions do: the offline mock
        /// draws paused runs in their own warning card rather than in the running
        /// list, and a menu bar that breathes while nothing is happening would be
        /// the product's one animation telling a lie. `RunProjection` is where the
        /// two meet and is the only place that converts between them.
        public var isLive: Bool { state == .running || state == .retrying }
    }

    /// One line of the dark terminal block.
    ///
    /// The writer formats these; the shell only paints them. That keeps the
    /// block's content in the process that actually knows what happened, and
    /// keeps the view from having to invent a timestamp for an event it did not
    /// witness.
    public struct RunLine: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// `14:09:02`, already formatted. Mono, `--term-dim` in the block.
        public var at: String
        /// `gemini`, `codex-cli`; empty for a run-level line like `merge pending`.
        public var member: String
        public var tone: LineTone
        public var text: String

        public init(id: String, at: String, member: String, tone: LineTone, text: String) {
            self.id = id
            self.at = at
            self.member = member
            self.tone = tone
            self.text = text
        }

        /// The four inks the mock's terminal block uses, and no others.
        ///
        /// There is no `info` case: DESIGN.md §2 scopes `--info` to provenance,
        /// and a run status painted in it would be the violation the design rule
        /// names. The absence is the enforcement.
        public enum LineTone: String, Codable, Equatable, Sendable, CaseIterable {
            case plain
            case dim
            case good
            case warn
            case bad
        }
    }

    /// The clarifying question a run is waiting on.
    public struct RunQuestion: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// 1-based, rendered as `Question 2 of 4`.
        public var ordinal: Int
        public var total: Int
        public var prompt: String
        public var helpText: String?
        /// The engine input this answer becomes, e.g. `decisionContext`.
        public var field: String?
        /// `Also sent to · iPhone (Luke) · answered there, it continues here`.
        public var alsoSentTo: String?

        public init(
            id: String, ordinal: Int, total: Int, prompt: String,
            helpText: String? = nil, field: String? = nil, alsoSentTo: String? = nil
        ) {
            self.id = id
            self.ordinal = ordinal
            self.total = total
            self.prompt = prompt
            self.helpText = helpText
            self.field = field
            self.alsoSentTo = alsoSentTo
        }

        public var position: String { "Question \(ordinal) of \(total)" }
    }

    /// The states a run can be in, as the shell sees them.
    ///
    /// `awaitingAnswer` and `stalled` are added by `DOS-run-lifecycle`: the brief
    /// requires a stalled run to be *"reported as stalled, distinctly from failed
    /// and from running"*, and the macOS run-failed frame draws it as its own
    /// `chip-warn` rather than as a variety of failure.
    ///
    /// **Decoding is lenient by design.** An unrecognised state decodes to
    /// `.unrecognised` rather than throwing, because a throw does not cost one
    /// run — `StatusReader` degrades any decode failure to `.empty`, so a
    /// sibling feature adding a seventh state would blank the budgets, the fleet
    /// and the spend on every older build. The version field guards a BREAKING
    /// change; a new enum case is not one, and it should not behave like one.
    public enum RunState: String, Codable, Equatable, Sendable, CaseIterable {
        case running
        case retrying
        case awaitingAnswer
        case paused
        case stalled
        case done
        case failed
        case cancelled
        /// Written by a newer sibling than this build knows. Stated, never guessed
        /// at: the surfaces say so rather than picking a state that looks close.
        case unrecognised

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = RunState(rawValue: raw) ?? .unrecognised
        }
    }

    public struct Budget: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// Display name — `"Gemini"`, `"Perplexity"`.
        public var provider: String
        public var spent: Decimal
        public var limit: Decimal
        /// `"Aug"`, `"Aug 2026"` — whatever the writer chose; the shell renders it.
        public var period: String

        public init(id: String, provider: String, spent: Decimal, limit: Decimal, period: String) {
            self.id = id
            self.provider = provider
            self.spent = spent
            self.limit = limit
            self.period = period
        }

        public var presentation: BudgetPresentation {
            BudgetPresentation.resolve(spent: spent, limit: limit)
        }
    }

    public struct Fleet: Codable, Equatable, Sendable {
        public var devices: [Device]

        public init(devices: [Device] = []) { self.devices = devices }

        public static let empty = Fleet()

        public var reachableCount: Int { devices.filter { $0.reachability == .reachable }.count }
        public var total: Int { devices.count }
    }

    public struct Device: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String
        public var reachability: DeviceReachability
        /// Mono detail: `"4 keys · 4 CLIs signed in · 2 running"`, or
        /// `"unreachable · last seen 3 days ago"`.
        public var detail: String

        public init(id: String, name: String, reachability: DeviceReachability, detail: String) {
            self.id = id
            self.name = name
            self.reachability = reachability
            self.detail = detail
        }

        /// Dimmed, never hidden.
        public var presentation: DevicePresentation { DevicePresentation.resolve(reachability) }
    }

    public struct Spend: Codable, Equatable, Sendable {
        public var spent: Decimal
        public var limit: Decimal
        public var keyCount: Int

        public init(spent: Decimal, limit: Decimal, keyCount: Int) {
            self.spent = spent
            self.limit = limit
            self.keyCount = keyCount
        }

        public var presentation: BudgetPresentation {
            BudgetPresentation.resolve(spent: spent, limit: limit)
        }
    }

    public struct Attention: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var kind: Kind
        public var message: String

        public init(id: String, kind: Kind, message: String) {
            self.id = id
            self.kind = kind
            self.message = message
        }

        public enum Kind: String, Codable, Equatable, Sendable {
            case budget
            case question
            case failure
        }
    }

    // MARK: - Derived state

    /// The state the shell shows before anything has written a status file: nothing
    /// running, nothing keyed. This is a state the design already draws (the mock's
    /// idle popover and first-run screen), not an invented placeholder.
    public static let empty = StatusSnapshot()

    public var liveRuns: [Run] { runs.filter(\.isLive) }
    public var hasLiveRun: Bool { !liveRuns.isEmpty }

    /// Attention beats running in the menu bar, per the widgets mock's three states.
    ///
    /// `stalled` counts: the brief requires it to be reported distinctly, and a
    /// state whose whole meaning is "nothing further will happen on its own"
    /// that did not raise the menu bar is a state nobody would ever see.
    public var needsAttention: Bool {
        !attention.isEmpty
            || budgets.contains { $0.presentation.tone == .breached }
            || runs.contains { $0.state == .failed || $0.state == .stalled }
    }

    // MARK: - Freshness

    /// How old a snapshot may be before the shell says so.
    ///
    /// DESIGN.md's widgets mock: "Stale is stated. It says so rather than showing a
    /// stale number as current." Thirty seconds is six missed writes at lifeline's
    /// five-second cadence — long enough not to flicker, short enough that a dead
    /// writer is visible within half a minute.
    public static let freshnessWindow: TimeInterval = 30

    public enum Freshness: Equatable, Sendable {
        case fresh
        case stale(age: TimeInterval)
        /// Nothing has ever been written. Distinct from stale: there is no old
        /// number to mislabel as current, so the shell shows its empty state plainly.
        case never
    }

    public func freshness(at now: Date) -> Freshness {
        guard updatedAt > 0 else { return .never }
        let written = Date(timeIntervalSince1970: Double(updatedAt) / 1000)
        let age = now.timeIntervalSince(written)
        // A snapshot from the future is a clock skew, not a stale read.
        if age < 0 { return .fresh }
        return age > Self.freshnessWindow ? .stale(age: age) : .fresh
    }
}
