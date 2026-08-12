import Foundation

/// Everything the menu bar panel renders, derived from a snapshot and nothing else.
///
/// The whole popover is a pure function of `(StatusSnapshot, Date)`. That is what
/// makes R3 — "the panel answers *what is happening right now* without the window"
/// — an assertion rather than a screenshot: `PopoverModelTests` builds a fixture
/// snapshot and checks every line the mock draws, with no SwiftUI in the process.
public struct PopoverModel: Equatable, Sendable {
    /// The mock's `.lab`: `This machine · Studio Mac`.
    public let machineLabel: String
    public let keyed: Bool
    /// `Keyed` / `Not keyed` — a chip, always paired with a dot, never colour alone.
    public let keyedChipTitle: String

    public let mode: Mode
    /// Things that happened, or are happening, that a person would want to know.
    ///
    /// The menu bar has grown a **dot** — a shape, never a colour, because the
    /// icon is a template image. The dot says something is here; this list is the
    /// only place that says what. Before it, `StatusSnapshot.attention` was
    /// written on every tick and read only by `needsAttention`, so every one of
    /// those messages reached a boolean and nothing else.
    public let attention: [AttentionRow]
    public let budgets: [BudgetRow]
    /// `3 Macs · 2 reachable`. The mock draws the fleet footer on the live variant
    /// only; nil on idle, which is the mock's own shape rather than an omission.
    public let fleetSummary: String?
    /// `Synced 14:21`, alongside the fleet summary.
    public let syncedAt: String?
    /// Set only when the snapshot has aged past its window. "Stale is stated"
    /// (widgets mock): the panel says so rather than presenting old numbers as
    /// current (R8).
    public let staleNotice: String?
    /// Set when the shell is showing an empty snapshot because the file could not
    /// be read, rather than because nothing has happened yet. Distinguishing the
    /// two is the difference between "nothing is running" and "I cannot tell".
    public let degradedNotice: String?
    /// Offline is paused, not failed — the mock's own framing.
    public let offlineNotice: String?

    public enum Mode: Equatable, Sendable {
        /// `Running · 2`, then a row per live run.
        case live(runs: [RunRow])
        /// The empty block, the last-finished line, and the month's spend.
        case idle(lastFinished: String?, spend: SpendSummary?)
    }

    public struct RunRow: Equatable, Sendable, Identifiable {
        public let id: String
        public let title: String
        /// `gemini · max · 12m 04s elapsed` — one mono line, per the mock.
        public let detail: String
        /// `~$3–7` / `$0`. A band; there is no code path here that produces a quote.
        public let cost: String
        /// A retrying member is a warning, not a failure.
        public let isRetrying: Bool
    }

    /// One line of the attention list.
    ///
    /// A chip and a sentence, never colour alone. The chip is `warning` for
    /// something refused and `neutral` for something merely not sent: a
    /// suppressed report is a standing condition and nothing is wrong, and
    /// alarming a person about a Mac that simply is not paired would train them
    /// to ignore the dot.
    ///
    /// **No `info` tone.** `--info` marks provenance and never status.
    public struct AttentionRow: Equatable, Sendable, Identifiable {
        public let id: String
        /// `A request was refused`, `Progress is not reaching your other devices`.
        public let title: String
        /// The sentence the host wrote, verbatim.
        public let detail: String
        public let chipTitle: String
        public let isWarning: Bool

        public init(id: String, title: String, detail: String, chipTitle: String, isWarning: Bool) {
            self.id = id
            self.title = title
            self.detail = detail
            self.chipTitle = chipTitle
            self.isWarning = isWarning
        }

        /// The heading for a kind. The host's message is the detail; this is what
        /// the person is being told the message is *about*, which a raw sentence
        /// out of a router does not say on its own.
        static func title(for kind: StatusSnapshot.Attention.Kind) -> String {
            switch kind {
            case .budget: return "A budget needs attention"
            case .question: return "A run is waiting on an answer"
            case .failure: return "A run stopped"
            case .refusal: return "A request was refused"
            case .suppressed: return "Progress is not reaching your other devices"
            // Deliberately not the same sentence as `suppressed`. That one is
            // about nothing being sent; this one is about something being sent
            // and not arriving, and a person who reads both needs to be able to
            // tell which happened.
            case .delivery: return "A progress report did not get through"
            // Written by a newer build than this one. Stated rather than dropped:
            // a row this build cannot name is still a row somebody was meant to
            // see, and hiding it would be worse than heading it plainly.
            case .unrecognised: return "Something needs attention"
            }
        }

        static func chipTitle(for kind: StatusSnapshot.Attention.Kind) -> String {
            switch kind {
            case .budget: return "Budget"
            case .question: return "Waiting"
            case .failure: return "Stopped"
            case .refusal: return "Refused"
            case .suppressed: return "Not sent"
            case .delivery: return "Failed"
            case .unrecognised: return "Notice"
            }
        }

        /// A suppression is not a warning. Nothing went wrong, the runs carry on
        /// here, and `RunProgressReporter` says so in its own words: *"Distinct
        /// from an error: nothing went wrong."*
        ///
        /// **Exhaustive on purpose.** This was `kind != .suppressed`, which meant
        /// every kind added after it became a warning without anyone choosing.
        /// A switch makes the tone a decision the compiler asks for, the way
        /// `title` and `chipTitle` already do.
        static func isWarning(_ kind: StatusSnapshot.Attention.Kind) -> Bool {
            switch kind {
            case .suppressed: return false
            // A report that came back badly is something a person expected to
            // happen and did not.
            case .budget, .question, .failure, .refusal, .delivery, .unrecognised:
                return true
            }
        }
    }

    public struct BudgetRow: Equatable, Sendable, Identifiable {
        public let id: String
        /// `GEMINI` — mono, upper.
        public let provider: String
        /// `$41.20 / $60 · Aug`.
        public let amounts: String
        public let presentation: BudgetPresentation
    }

    public struct SpendSummary: Equatable, Sendable {
        /// `$58.60`.
        public let spent: String
        /// `of $110 across 4 keys`.
        public let context: String
        public let presentation: BudgetPresentation
    }

    /// The panel's two actions. `Start research` is this surface's single filled-red
    /// moment (DESIGN.md §2), which is why `Open window` is a ghost button.
    public static let primaryAction = "Start research"
    public static let secondaryAction = "Open window"

    /// One filled red per viewport, declared rather than assumed.
    public static var accentBudget: AccentBudget {
        var budget = AccentBudget()
        budget.declareFilledRed(primaryAction)
        return budget
    }

    // MARK: - Derivation

    public static func make(
        from load: StatusLoad,
        now: Date,
        calendar: Calendar = .current
    ) -> PopoverModel {
        let snapshot = load.snapshot
        let freshness = snapshot.freshness(at: now)

        let staleNotice: String?
        if case let .stale(age) = freshness {
            staleNotice = "Last updated \(ElapsedFormatter.compact(age)) ago — this may be out of date."
        } else {
            staleNotice = nil
        }

        let degradedNotice: String?
        switch load.outcome {
        case .loaded, .absent:
            degradedNotice = nil
        case .unreadable:
            degradedNotice = "Cannot read the status file. Showing nothing rather than something wrong."
        case .malformed:
            degradedNotice = "The status file could not be understood. Showing nothing rather than something wrong."
        case let .unsupportedVersion(version):
            degradedNotice = "The status file is version \(version); this app understands \(StatusSnapshot.currentVersion). Update Dossier."
        }

        let budgets = snapshot.budgets.map { budget in
            BudgetRow(
                id: budget.id,
                provider: budget.provider.uppercased(),
                amounts: "\(money(budget.spent)) / \(money(budget.limit)) · \(budget.period)",
                presentation: budget.presentation
            )
        }

        let attention = snapshot.attention.map { row in
            AttentionRow(
                id: row.id,
                title: AttentionRow.title(for: row.kind),
                detail: row.message,
                chipTitle: AttentionRow.chipTitle(for: row.kind),
                isWarning: AttentionRow.isWarning(row.kind)
            )
        }

        let liveRuns = snapshot.liveRuns
        let mode: Mode
        if liveRuns.isEmpty {
            mode = .idle(
                lastFinished: lastFinishedLine(in: snapshot, now: now),
                spend: snapshot.spendThisMonth.map { spend in
                    SpendSummary(
                        spent: money(spend.spent),
                        context: "of \(money(spend.limit)) across \(spend.keyCount) \(spend.keyCount == 1 ? "key" : "keys")",
                        presentation: spend.presentation
                    )
                }
            )
        } else {
            mode = .live(runs: liveRuns.map { run in
                let elapsed = run.progress(now: now).elapsed
                return RunRow(
                    id: run.id,
                    title: run.title,
                    detail: "\(run.runner) · \(ElapsedFormatter.compact(elapsed)) elapsed",
                    cost: run.costBand.formatted,
                    isRetrying: run.state == .retrying
                )
            })
        }

        // The mock draws the fleet footer on the live panel only.
        let fleetSummary: String?
        let syncedAt: String?
        if liveRuns.isEmpty || snapshot.fleet.total == 0 {
            fleetSummary = nil
            syncedAt = nil
        } else {
            let total = snapshot.fleet.total
            fleetSummary = "\(total) \(total == 1 ? "device" : "devices") · \(snapshot.fleet.reachableCount) reachable"
            syncedAt = freshness == .fresh ? "Synced \(clockTime(snapshot.updatedAt, calendar: calendar))" : nil
        }

        return PopoverModel(
            machineLabel: "This machine · \(snapshot.machine.name)",
            keyed: snapshot.machine.keyed,
            keyedChipTitle: snapshot.machine.keyed ? "Keyed" : "Not keyed",
            mode: mode,
            attention: attention,
            budgets: budgets,
            fleetSummary: fleetSummary,
            syncedAt: syncedAt,
            staleNotice: staleNotice,
            degradedNotice: degradedNotice,
            offlineNotice: snapshot.online ? nil : "Paused — offline. Runs resume on their own when the connection returns."
        )
    }

    // MARK: - Formatting

    /// `41 minutes ago — “Vector DB memory claims”`, the mock's own line. Prose, not
    /// the mono counter: this is a sentence, and `41m 00s` reads as a stopwatch.
    private static func lastFinishedLine(in snapshot: StatusSnapshot, now: Date) -> String? {
        let settled = snapshot.runs
            .filter { $0.state == .done }
            .compactMap { run -> (Int, String)? in
                guard let finished = run.finishedAt else { return nil }
                return (finished, run.title)
            }
        guard let latest = settled.max(by: { $0.0 < $1.0 }) else { return nil }
        let age = now.timeIntervalSince(Date(timeIntervalSince1970: Double(latest.0) / 1000))
        return "Last finished \(ElapsedFormatter.prose(max(0, age))) ago — “\(latest.1)”."
    }

    /// `$60`, `$41.20`. Whole amounts drop the cents, exactly as the mock writes
    /// `$41.20 / $60`.
    static func money(_ value: Decimal) -> String {
        let double = (value as NSDecimalNumber).doubleValue
        if double == double.rounded() { return "$\(Int(double))" }
        return String(format: "$%.2f", double)
    }

    private static func clockTime(_ epochMillis: Int, calendar: Calendar) -> String {
        let date = Date(timeIntervalSince1970: Double(epochMillis) / 1000)
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
}
