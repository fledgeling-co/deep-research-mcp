import Foundation

/// The widget surfaces' read of the status contract.
///
/// **This is a second decoder of one contract, deliberately.**
/// `AppCore.StatusSnapshot` decodes the same JSON for the Mac shell. Two
/// decoders is the drift hazard this repo has already been bitten by twice, so
/// the two are pinned to each other by `packages/contract/src/status.fixtures.json`
/// — a fixture table both `AppCoreTests` and `DossierKitTests` decode field by
/// field. Drift on either side fails the other side's suite, which is the same
/// mechanism that pins `Budget.swift` to `budget.ts`.
///
/// The duplication exists because a widget extension is a separate process on
/// two different platforms, and `AppCore` is `.macOS(.v14)`-only. Only this
/// package can be linked by both an iOS widget extension and a macOS one, which
/// is what "shared timeline code, not two implementations that drift" requires.
///
/// It reads **less** than the shell does, on purpose: a decoder that took fields
/// it never renders would fail the fixture for changes that cannot affect it.
public struct WidgetSnapshot: Decodable, Sendable, Equatable {
    /// Milliseconds since the epoch, as the contract carries it.
    public let updatedAtMillis: Int
    public let machineName: String
    public let runs: [Run]
    public let budgets: [Budget]
    public let latestReport: Report?
    public let fleet: Fleet
    public let spendThisMonth: Spend?
    public let attention: [Attention]

    public init(
        updatedAtMillis: Int,
        machineName: String,
        runs: [Run] = [],
        budgets: [Budget] = [],
        latestReport: Report? = nil,
        fleet: Fleet = Fleet(devices: []),
        spendThisMonth: Spend? = nil,
        attention: [Attention] = []
    ) {
        self.updatedAtMillis = updatedAtMillis
        self.machineName = machineName
        self.runs = runs
        self.budgets = budgets
        self.latestReport = latestReport
        self.fleet = fleet
        self.spendThisMonth = spendThisMonth
        self.attention = attention
    }

    // MARK: - Decoding the shell's contract

    private enum CodingKeys: String, CodingKey {
        case updatedAt, machine, runs, budgets, latestReport, fleet, spendThisMonth, attention
    }

    private struct MachineBlock: Decodable { let name: String }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        updatedAtMillis = try c.decodeIfPresent(Int.self, forKey: .updatedAt) ?? 0
        machineName = try c.decodeIfPresent(MachineBlock.self, forKey: .machine)?.name ?? "This Mac"
        runs = try c.decodeIfPresent([Run].self, forKey: .runs) ?? []
        budgets = try c.decodeIfPresent([Budget].self, forKey: .budgets) ?? []
        latestReport = try c.decodeIfPresent(Report.self, forKey: .latestReport)
        fleet = try c.decodeIfPresent(Fleet.self, forKey: .fleet) ?? Fleet(devices: [])
        spendThisMonth = try c.decodeIfPresent(Spend.self, forKey: .spendThisMonth)
        attention = try c.decodeIfPresent([Attention].self, forKey: .attention) ?? []
    }

    /// Nothing has ever been written. Distinct from a snapshot that is merely
    /// old: there is no stale number here to mislabel as current.
    public static let never = WidgetSnapshot(updatedAtMillis: 0, machineName: "This Mac")

    // MARK: - Nested shapes

    public struct Run: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        /// The AI-generated title. Every surface that names a run uses it.
        public let title: String
        /// Mono detail: `"panel of 5"`, `"gemini · max"`.
        public let runner: String
        public let startedAtMillis: Int
        public let finishedAtMillis: Int?
        public let state: RunState
        public let costLowUsd: Double?
        public let costHighUsd: Double?
        public let running: Int
        public let done: Int
        public let retrying: Int

        private enum CodingKeys: String, CodingKey {
            case id, title, runner, state, running, done, retrying
            case startedAtMillis = "startedAt"
            case finishedAtMillis = "finishedAt"
            case costLowUsd = "costLow"
            case costHighUsd = "costHigh"
        }

        public init(
            id: String, title: String, runner: String, startedAtMillis: Int,
            finishedAtMillis: Int? = nil, state: RunState,
            costLowUsd: Double? = nil, costHighUsd: Double? = nil,
            running: Int = 0, done: Int = 0, retrying: Int = 0
        ) {
            self.id = id
            self.title = title
            self.runner = runner
            self.startedAtMillis = startedAtMillis
            self.finishedAtMillis = finishedAtMillis
            self.state = state
            self.costLowUsd = costLowUsd
            self.costHighUsd = costHighUsd
            self.running = running
            self.done = done
            self.retrying = retrying
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            title = try c.decode(String.self, forKey: .title)
            runner = try c.decodeIfPresent(String.self, forKey: .runner) ?? ""
            startedAtMillis = try c.decode(Int.self, forKey: .startedAtMillis)
            finishedAtMillis = try c.decodeIfPresent(Int.self, forKey: .finishedAtMillis)
            // An unrecognised state is `paused`, not a throw: a snapshot written
            // by a newer writer must not blank the widget. Paused holds the
            // Activity and is still watchdogged, so an unknown state cannot
            // become the stuck-forever case either.
            state = RunState(rawValue: try c.decode(String.self, forKey: .state)) ?? .paused
            costLowUsd = try c.decodeIfPresent(Double.self, forKey: .costLowUsd)
            costHighUsd = try c.decodeIfPresent(Double.self, forKey: .costHighUsd)
            running = try c.decodeIfPresent(Int.self, forKey: .running) ?? 0
            done = try c.decodeIfPresent(Int.self, forKey: .done) ?? 0
            retrying = try c.decodeIfPresent(Int.self, forKey: .retrying) ?? 0
        }

        public var startedAt: Date { Date(timeIntervalSince1970: Double(startedAtMillis) / 1000) }

        /// A run with no band is free; there is no path that turns a band into a
        /// single number (DESIGN.md §7).
        public var costBand: CostBand? {
            guard let low = costLowUsd, let high = costHighUsd, high > 0 else { return nil }
            return CostBand(lowUsd: low, highUsd: high)
        }

        public func progress(at now: Date) -> RunProgressView {
            RunProgressView(
                elapsed: max(0, now.timeIntervalSince(startedAt)),
                running: running, done: done, retrying: retrying
            )
        }
    }

    /// The contract's own run states. `stalled` and `refused-for-budget` are
    /// deliberately absent — see `Settlement`.
    public enum RunState: String, Decodable, Sendable, Equatable {
        case running, retrying, paused, done, failed, cancelled

        /// `paused` is not live and not settled: it can resume. It holds the
        /// Activity, and both watchdogs still apply to it.
        public var isLive: Bool { self == .running || self == .retrying }
    }

    public struct Budget: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let provider: String
        /// **Decimal dollars, because that is what the status contract carries.**
        ///
        /// Everything else in this package is integer cents — `Money`,
        /// `BudgetPosition`, `BudgetGuard`. The status file is the exception:
        /// `AppCore.StatusSnapshot.Budget` declares `spent`/`limit` as `Decimal`
        /// and predates the cents decision, so the widget reads what is actually
        /// written and converts at this boundary rather than at the call sites.
        /// `Decimal` is exact, so nothing is lost either way — but a reader that
        /// guessed cents would render `$41.20` as `$4,120.00`, which is why this
        /// is spelled out.
        public let spentUsd: Decimal
        public let limitUsd: Decimal
        /// `"Aug"` on the popover, `"August"` on the medium widget's header.
        public let period: String
        public let periodLong: String?

        private enum CodingKeys: String, CodingKey {
            case id, provider, period, periodLong
            case spentUsd = "spent"
            case limitUsd = "limit"
        }

        public init(id: String, provider: String, spentUsd: Decimal, limitUsd: Decimal,
                    period: String, periodLong: String? = nil) {
            self.id = id
            self.provider = provider
            self.spentUsd = spentUsd
            self.limitUsd = limitUsd
            self.period = period
            self.periodLong = periodLong
        }

        public var spentCents: Cents { centsFromDecimalUsd(spentUsd) }
        public var limitCents: Cents { centsFromDecimalUsd(limitUsd) }

        /// Resolved through the one budget rule set, never re-derived here.
        public var position: BudgetPosition {
            BudgetPosition.resolve(
                limitCents: limitCents, settledCents: spentCents, committedCents: 0
            )
        }
    }

    /// The large widget's second half. A row that is a bare title is not worth a
    /// home-screen slot; the one-line summary is what makes it one (APPS-00).
    public struct Report: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let title: String
        public let summary: String
        public let independentDomains: Int
        public let landedAtMillis: Int

        private enum CodingKeys: String, CodingKey {
            case id, title, summary, independentDomains
            case landedAtMillis = "landedAt"
        }

        public init(id: String, title: String, summary: String,
                    independentDomains: Int, landedAtMillis: Int) {
            self.id = id
            self.title = title
            self.summary = summary
            self.independentDomains = independentDomains
            self.landedAtMillis = landedAtMillis
        }

        public var landedAt: Date { Date(timeIntervalSince1970: Double(landedAtMillis) / 1000) }
    }

    /// Fleet counts are **derived from `devices`**, exactly as
    /// `AppCore.StatusSnapshot.Fleet` derives them. Storing a count the writer
    /// also had to compute is how two readers of one file start disagreeing
    /// about how many Macs there are.
    public struct Fleet: Decodable, Sendable, Equatable {
        public let devices: [Device]

        public init(devices: [Device]) { self.devices = devices }

        /// Convenience for tests and previews; decoding always goes via devices.
        public init(total: Int, reachable: Int) {
            self.devices = (0 ..< total).map {
                Device(id: "d\($0)", reachability: $0 < reachable ? "reachable" : "unreachable")
            }
        }

        public struct Device: Decodable, Sendable, Equatable {
            public let id: String
            public let reachability: String

            public init(id: String, reachability: String) {
                self.id = id
                self.reachability = reachability
            }
        }

        public var total: Int { devices.count }
        public var reachable: Int { devices.filter { $0.reachability == "reachable" }.count }

        /// `3 Macs · 2 ready` — the empty small widget's footer.
        public var summary: String {
            "\(total) \(total == 1 ? "Mac" : "Macs") · \(reachable) ready"
        }
    }

    public struct Spend: Decodable, Sendable, Equatable {
        /// Decimal dollars, as the contract carries it — see `Budget`.
        public let spentUsd: Decimal

        private enum CodingKeys: String, CodingKey { case spentUsd = "spent" }

        public init(spentUsd: Decimal) { self.spentUsd = spentUsd }

        public var spentCents: Cents { centsFromDecimalUsd(spentUsd) }
    }

    public struct Attention: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let kind: Kind
        public let message: String

        public init(id: String, kind: Kind, message: String) {
            self.id = id
            self.kind = kind
            self.message = message
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            kind = Kind(rawValue: try c.decode(String.self, forKey: .kind)) ?? .failure
            message = try c.decode(String.self, forKey: .message)
        }

        private enum CodingKeys: String, CodingKey { case id, kind, message }

        public enum Kind: String, Decodable, Sendable, Equatable {
            case budget, question, failure
        }
    }

    // MARK: - Derived

    /// The run every surface is about. The most recently started live one, so a
    /// second dispatch does not silently take over the first one's Activity.
    public var liveRun: Run? {
        runs.filter { $0.state.isLive || $0.state == .paused }
            .max { $0.startedAtMillis < $1.startedAtMillis }
    }

    /// The most recently finished run, for the idle surfaces' "Last landed" line.
    public var lastSettledRun: Run? {
        runs.filter { $0.finishedAtMillis != nil }
            .max { ($0.finishedAtMillis ?? 0) < ($1.finishedAtMillis ?? 0) }
    }

    /// Tightest first — the widget shows the budgets closest to refusing a run,
    /// which are the only ones worth a glance.
    public var budgetsByPressure: [Budget] {
        budgets.sorted { $0.position.fraction > $1.position.fraction }
    }

    public var hasBreachedBudget: Bool {
        budgets.contains { $0.position.tone == .breached }
    }

    public var updatedAt: Date? {
        updatedAtMillis > 0 ? Date(timeIntervalSince1970: Double(updatedAtMillis) / 1000) : nil
    }
}

/// What a run's progress is allowed to say.
///
/// **There is deliberately no fraction, percent or `Double` here.** DESIGN.md §5:
/// a 4–60 minute job that fakes a percentage is lying, and a widget is the most
/// tempting place in the product to invent one. The rule is enforced by there
/// being no field to render it from, in the same way `BudgetMeterStyle` has no
/// red case.
public struct RunProgressView: Sendable, Equatable {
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

    public var members: Int { running + done + retrying }

    /// `12:04`, and `1:02:04` once a run passes the hour. Mono everywhere it is
    /// rendered; minute resolution is all any of these surfaces show, which is
    /// what lets a timeline pre-compute a correct clock (see `WidgetTimeline`).
    public var clock: String {
        let total = max(0, Int(elapsed))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let seconds = total % 60
        if hours > 0 {
            return "\(hours):" + String(format: "%02d:%02d", minutes, seconds)
        }
        return "\(minutes):" + String(format: "%02d", seconds)
    }

    /// `2 running · 2 done · 1 retrying`, dropping the zeroes. The mock writes it
    /// exactly this way on the Lock Screen and the large widget.
    public var memberLine: String {
        var parts: [String] = []
        if running > 0 { parts.append("\(running) running") }
        if done > 0 { parts.append("\(done) done") }
        if retrying > 0 { parts.append("\(retrying) retrying") }
        return parts.isEmpty ? "starting" : parts.joined(separator: " · ")
    }

    /// The tighter form the expanded island and the compact accessory use.
    public var shortMemberLine: String {
        var parts: [String] = []
        if running > 0 { parts.append("\(running) running") }
        if retrying > 0 { parts.append("\(retrying) retrying") }
        return parts.isEmpty ? memberLine : parts.joined(separator: " · ")
    }

    /// `2 of 5 done` — a count of members, not a progress percentage. The
    /// distinction is the whole point: this number is a fact about how many
    /// backends have reported, and it never implies how far through the work is.
    public var doneOfMembers: String { "\(done) of \(members) done" }
}

/// Decimal dollars into integer cents, exactly.
///
/// The status contract carries money as `Decimal` dollars; every budget rule in
/// this package works in integer cents. `Decimal` arithmetic is exact, so this
/// conversion loses nothing — which is the whole reason the contract's choice is
/// safe to keep rather than something to fix under a live sibling.
func centsFromDecimalUsd(_ usd: Decimal) -> Cents {
    var scaled = usd * 100
    var rounded = Decimal()
    NSDecimalRound(&rounded, &scaled, 0, .plain)
    return NSDecimalNumber(decimal: rounded).intValue
}
