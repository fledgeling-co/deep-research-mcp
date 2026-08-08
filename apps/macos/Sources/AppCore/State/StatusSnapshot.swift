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

        public init(
            id: String, title: String, runner: String, startedAt: Int,
            finishedAt: Int? = nil,
            state: RunState, costLow: Decimal? = nil, costHigh: Decimal? = nil,
            running: Int = 0, done: Int = 0, retrying: Int = 0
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

        public var isLive: Bool { state == .running || state == .retrying }
    }

    public enum RunState: String, Codable, Equatable, Sendable {
        case running
        case retrying
        case paused
        case done
        case failed
        case cancelled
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
    public var needsAttention: Bool {
        !attention.isEmpty
            || budgets.contains { $0.presentation.tone == .breached }
            || runs.contains { $0.state == .failed }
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
