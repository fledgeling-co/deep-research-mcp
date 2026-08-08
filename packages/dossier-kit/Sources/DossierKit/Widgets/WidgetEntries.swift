import Foundation

/// The paper families. The Mac's Notification Centre / Desktop widget is one of
/// them rather than a separate implementation — that is what "sharing the iOS
/// timeline code" means in practice.
public enum PaperFamily: String, Sendable, Equatable, CaseIterable {
    case small
    case medium
    case large
    case macNotificationCentre
}

public enum AccessoryFamily: String, Sendable, Equatable, CaseIterable {
    case circular
    case rectangular
    case inline
}

/// One snapshot, reduced for every surface.
///
/// Each reduction is a pure function of `(snapshot, date)`, which is what makes
/// the timeline trick in `WidgetTimeline` work: an entry can be computed for a
/// date thirty minutes from now and be correct, because everything it needs is
/// derivable from `startedAt` and `updatedAt`.
///
/// It also means a widget whose writer has died **turns itself into the stopped
/// state on schedule**, with no reload and nobody alive to tell it. The stuck
/// widget is killed at the same layer as the stuck Activity, and by the same
/// mechanism.
public enum WidgetEntries {

    // MARK: - Paper

    public static func paper(
        _ snapshot: WidgetSnapshot,
        family: PaperFamily,
        at date: Date
    ) -> PaperEntry {
        let staleness = ActivityLifecycle.staleness(
            ofSnapshotUpdatedAtMillis: snapshot.updatedAtMillis, now: date
        )
        let block = runBlock(snapshot, at: date)

        switch family {
        case .small:
            return small(snapshot, block: block, staleness: staleness, at: date)
        case .medium:
            return medium(snapshot, staleness: staleness, at: date)
        case .large:
            return large(snapshot, block: block, staleness: staleness, at: date)
        case .macNotificationCentre:
            return macNotificationCentre(snapshot, block: block, staleness: staleness, at: date)
        }
    }

    /// Small — the run. Elapsed is the number; the title is the context.
    private static func small(
        _ snapshot: WidgetSnapshot, block: RunBlock?,
        staleness: ActivityLifecycle.Staleness, at date: Date
    ) -> PaperEntry {
        guard let block else { return empty(snapshot, staleness: staleness, at: date) }
        return PaperEntry(
            date: date, staleness: staleness,
            eyebrow: block.dot == .live ? "Running" : "Stopped",
            dot: block.dot,
            run: block,
            footerLeading: block.machineAndCost,
            link: .run(id: block.runId)
        )
    }

    /// Medium — budgets, per key, as everywhere else. This family answers "how
    /// much is left" and deliberately drops the run: a warning that arrives only
    /// inside the app arrives after the money is gone.
    private static func medium(
        _ snapshot: WidgetSnapshot,
        staleness: ActivityLifecycle.Staleness, at date: Date
    ) -> PaperEntry {
        let rows = budgetRows(snapshot, limit: 3)
        guard !rows.isEmpty else {
            return PaperEntry(
                date: date, staleness: staleness, eyebrow: "Budgets", dot: .none,
                restingLines: ["No budgets set", "Every key can carry its own"],
                link: .newRun
            )
        }
        let period = snapshot.budgets.first?.periodLong ?? snapshot.budgets.first?.period
        return PaperEntry(
            date: date, staleness: staleness,
            eyebrow: period.map { "Budgets · \($0)" } ?? "Budgets",
            dot: snapshot.hasBreachedBudget ? .warn : .none,
            budgets: rows,
            link: rows[0].link
        )
    }

    /// Large — everything. The run, the last report with its one-line summary,
    /// and the month's spend.
    private static func large(
        _ snapshot: WidgetSnapshot, block: RunBlock?,
        staleness: ActivityLifecycle.Staleness, at date: Date
    ) -> PaperEntry {
        let report = reportBlock(snapshot)
        let resting = block == nil ? restingLines(snapshot, at: date) : []
        return PaperEntry(
            date: date, staleness: staleness,
            eyebrow: "Dossier",
            dot: block?.dot ?? idleDot(snapshot),
            run: block,
            report: report,
            restingLines: resting,
            footerLeading: report?.domains,
            footerTrailing: monthSpend(snapshot),
            link: block.map { .run(id: $0.runId) } ?? report.map { .report(id: $0.reportId) } ?? .newRun
        )
    }

    /// The Mac's Notification Centre / Desktop widget: the run and the two
    /// tightest budgets. It drops the report block — the Mac has the window
    /// three inches away.
    private static func macNotificationCentre(
        _ snapshot: WidgetSnapshot, block: RunBlock?,
        staleness: ActivityLifecycle.Staleness, at date: Date
    ) -> PaperEntry {
        PaperEntry(
            date: date, staleness: staleness,
            eyebrow: "Dossier",
            dot: block?.dot ?? idleDot(snapshot),
            run: block,
            budgets: budgetRows(snapshot, limit: 2),
            restingLines: block == nil ? restingLines(snapshot, at: date) : [],
            link: block.map { .run(id: $0.runId) } ?? .fleet
        )
    }

    /// Nothing running. Says what is true and what is available, never a blank
    /// tile — the mock draws this state explicitly.
    private static func empty(
        _ snapshot: WidgetSnapshot,
        staleness: ActivityLifecycle.Staleness, at date: Date
    ) -> PaperEntry {
        PaperEntry(
            date: date, staleness: staleness, eyebrow: "Dossier",
            dot: idleDot(snapshot),
            restingLines: restingLines(snapshot, at: date),
            footerLeading: snapshot.fleet.summary,
            link: .newRun
        )
    }

    // MARK: - Accessory

    /// The Lock Screen accessory families, in vibrant monochrome.
    ///
    /// State is carried by glyph and number because there is no colour to carry
    /// it with, and `AccessoryEntry` has no field that could hold one.
    ///
    /// A breached budget outranks a live run here: it is the one thing that
    /// changes what the next tap can do, and there is only one line to say it in.
    public static func accessory(
        _ snapshot: WidgetSnapshot,
        family: AccessoryFamily,
        at date: Date
    ) -> AccessoryEntry {
        let block = runBlock(snapshot, at: date)
        let breach = snapshot.budgetsByPressure.first { $0.position.tone == .breached }

        if let breach, block?.dot != .live {
            let label = providerLabel(breach.provider)
            switch family {
            case .circular:
                return AccessoryEntry(
                    date: date, glyph: .breached,
                    headline: Money.format(breach.position.limitCents, .compact),
                    caption: "OVER", link: .budget(provider: providerId(breach.provider))
                )
            case .rectangular:
                return AccessoryEntry(
                    date: date, glyph: .breached,
                    headline: "\(label) budget reached",
                    caption: "DOSSIER · BUDGET",
                    detail: Money.pair(spent: breach.position.spentCents,
                                       limit: breach.position.limitCents, .compact),
                    link: .budget(provider: providerId(breach.provider))
                )
            case .inline:
                return AccessoryEntry(
                    date: date, glyph: .breached,
                    headline: "\(label) budget reached",
                    link: .budget(provider: providerId(breach.provider))
                )
            }
        }

        guard let block, block.dot == .live else {
            let landed = lastLanded(snapshot, at: date)
            switch family {
            case .circular:
                return AccessoryEntry(date: date, glyph: .idle, headline: "—",
                                      caption: "IDLE", link: .newRun)
            case .rectangular:
                return AccessoryEntry(
                    date: date, glyph: .idle, headline: "Nothing running",
                    caption: "DOSSIER", detail: landed ?? snapshot.fleet.summary, link: .newRun
                )
            case .inline:
                return AccessoryEntry(date: date, glyph: .idle,
                                      headline: "Nothing running", link: .newRun)
            }
        }

        let clock = block.progress.clock
        switch family {
        case .circular:
            return AccessoryEntry(date: date, glyph: .running, headline: clock,
                                  caption: "RUN", link: .run(id: block.runId))
        case .rectangular:
            return AccessoryEntry(
                date: date, glyph: .running, headline: block.title,
                caption: "DOSSIER · RUNNING",
                detail: "\(clock) · \(block.progress.doneOfMembers)",
                link: .run(id: block.runId)
            )
        case .inline:
            let count = max(1, block.progress.running)
            return AccessoryEntry(
                date: date, glyph: .running,
                headline: "\(count) running · \(clock)", link: .run(id: block.runId)
            )
        }
    }

    // MARK: - Live Activity

    /// One Activity reduced five ways. What each presentation **drops** is the
    /// design decision; a reduction that truncated instead would make a small
    /// surface illegible rather than terse.
    public static func activity(
        _ snapshot: WidgetSnapshot,
        presentation: ActivityPresentation,
        at date: Date
    ) -> ActivityEntry? {
        guard let block = runBlock(snapshot, at: date) else { return nil }
        let link = DeepLink.run(id: block.runId)
        let eyebrow = block.dot == .live
            ? "Dossier · running on \(block.machine)"
            : "Dossier · stopped"

        switch presentation {
        case .lockScreen, .standBy:
            return ActivityEntry(
                presentation: presentation, dot: block.dot, eyebrow: eyebrow,
                title: block.title, members: block.progress.memberLine,
                clock: block.progress.clock,
                costBand: costLine(block),
                terminalNote: block.terminalNote, link: link
            )
        case .islandCompact:
            // The title is DROPPED, not truncated. At 216×37pt a truncated title
            // is a few characters and an ellipsis, which is worse than the dot
            // and the clock alone.
            return ActivityEntry(
                presentation: presentation, dot: block.dot, eyebrow: "dossier",
                title: nil, members: nil, clock: block.progress.clock,
                costBand: nil, terminalNote: nil, link: link
            )
        case .islandMinimal:
            return ActivityEntry(
                presentation: presentation, dot: block.dot, eyebrow: nil,
                title: nil, members: nil, clock: nil, costBand: nil,
                terminalNote: nil, link: link
            )
        case .islandExpanded:
            // Taller than compact, still glanceable: the cost band is the one
            // line too many.
            return ActivityEntry(
                presentation: presentation, dot: block.dot,
                eyebrow: block.dot == .live ? "Running · \(block.machine)" : "Stopped",
                title: block.title, members: block.progress.shortMemberLine,
                clock: block.progress.clock, costBand: nil,
                terminalNote: block.terminalNote, link: link
            )
        }
    }

    // MARK: - Shared reductions

    /// The run every surface is about, resolved at `date` so a settled or
    /// stalled run reads as stopped without anyone updating anything.
    static func runBlock(_ snapshot: WidgetSnapshot, at date: Date) -> RunBlock? {
        guard let run = snapshot.liveRun ?? snapshot.lastSettledRun else { return nil }
        let phase = ActivityLifecycle.phase(
            of: run, snapshotUpdatedAtMillis: snapshot.updatedAtMillis, now: date
        )
        let progress = run.progress(at: date)

        switch phase {
        case .live:
            return RunBlock(
                runId: run.id, title: run.title, machine: snapshot.machineName,
                runner: run.runner, progress: progress, costBand: run.costBand,
                dot: .live
            )
        case .held:
            return RunBlock(
                runId: run.id, title: run.title, machine: snapshot.machineName,
                runner: run.runner, progress: progress, costBand: run.costBand,
                dot: .warn, terminalNote: "Paused after \(progress.elapsedWords)"
            )
        case let .settled(settlement):
            // A settled run stops being the subject once it is old news. Without
            // this a widget shows a run that finished this morning as though it
            // were the current one — the stuck-Activity failure with a longer
            // fuse. `settledLinger` is the same window the Activity uses, so the
            // two surfaces stop saying it at the same moment.
            let settledAt = settledMoment(run, snapshot: snapshot, settlement: settlement)
            guard date.timeIntervalSince(settledAt) <= ActivityLifecycle.settledLinger else {
                return nil
            }
            // A settled run's elapsed is frozen at the moment it finished, not
            // counted on: a stopped run whose clock keeps ticking is the same
            // lie as a stuck Activity, in a smaller font.
            let frozen = frozenProgress(run, settlement: settlement, at: date)
            return RunBlock(
                runId: run.id, title: run.title, machine: snapshot.machineName,
                runner: run.runner, progress: frozen, costBand: run.costBand,
                dot: settlement == .done ? .ok : .warn,
                terminalNote: terminalNote(settlement, elapsed: frozen.elapsedWords)
            )
        }
    }

    /// When a run stopped, for surfaces that need to know how long ago that was.
    ///
    /// A stalled run never reported a finish — that is what stalled means — so
    /// the moment is whichever watchdog fired, which is computable from the same
    /// two clocks the watchdogs use.
    private static func settledMoment(
        _ run: WidgetSnapshot.Run,
        snapshot: WidgetSnapshot,
        settlement: ActivityLifecycle.Settlement
    ) -> Date {
        if let finished = run.finishedAtMillis {
            return Date(timeIntervalSince1970: Double(finished) / 1000)
        }
        if settlement == .stalled {
            let stall = snapshot.updatedAt?
                .addingTimeInterval(ActivityLifecycle.stallDeadline) ?? .distantFuture
            let ceiling = run.startedAt.addingTimeInterval(ActivityLifecycle.absoluteCeiling)
            return min(stall, ceiling)
        }
        // Settled but with no finish time: the writer's last word is the best
        // available answer, and it said this run was over.
        return snapshot.updatedAt ?? run.startedAt
    }

    private static func frozenProgress(
        _ run: WidgetSnapshot.Run,
        settlement: ActivityLifecycle.Settlement,
        at date: Date
    ) -> RunProgressView {
        // A run that reported a finish time froze there. A stalled one never
        // did, so the best available answer is how long it had been going when
        // the last snapshot said it was alive.
        if let finished = run.finishedAtMillis {
            let end = Date(timeIntervalSince1970: Double(finished) / 1000)
            return RunProgressView(
                elapsed: max(0, end.timeIntervalSince(run.startedAt)),
                running: 0, done: run.done, retrying: run.retrying
            )
        }
        return run.progress(at: date)
    }

    /// What the stopped card says.
    ///
    /// The mock's version reads "Stalled after 4m 12s — $0.90 committed is not
    /// refunded". The money clause is **absent here**, because the status
    /// contract carries a cost *band* and no committed figure — and turning a
    /// band into "$0.90" is precisely the quote the design forbids. Filed as a
    /// deferred child rather than invented.
    private static func terminalNote(
        _ settlement: ActivityLifecycle.Settlement, elapsed: String
    ) -> String {
        switch settlement {
        case .done: return "Report ready"
        case .failed: return "Failed after \(elapsed)"
        case .cancelled: return "Stopped after \(elapsed)"
        case .stalled: return "Stalled after \(elapsed)"
        case .refusedForBudget: return "Refused — nothing has been charged"
        }
    }

    private static func costLine(_ block: RunBlock) -> String? {
        guard let band = block.costBand else { return nil }
        let members = block.progress.members
        guard members > 0 else { return "\(band.formatted) estimated" }
        return "\(band.formatted) estimated · panel of \(members)"
    }

    static func budgetRows(_ snapshot: WidgetSnapshot, limit: Int) -> [BudgetRow] {
        snapshot.budgetsByPressure.prefix(limit).map { budget in
            BudgetRow(
                provider: providerId(budget.provider),
                providerLabel: providerLabel(budget.provider),
                pair: Money.pair(spent: budget.spentCents, limit: budget.limitCents, .compact),
                position: budget.position,
                link: .budget(provider: providerId(budget.provider))
            )
        }
    }

    private static func reportBlock(_ snapshot: WidgetSnapshot) -> ReportBlock? {
        guard let report = snapshot.latestReport else { return nil }
        return ReportBlock(
            reportId: report.id, title: report.title, summary: report.summary,
            domains: "\(report.independentDomains) \(report.independentDomains == 1 ? "domain" : "domains")"
        )
    }

    private static func restingLines(_ snapshot: WidgetSnapshot, at date: Date) -> [String] {
        var lines = ["Nothing running"]
        if let landed = lastLanded(snapshot, at: date) { lines.append(landed) }
        return lines
    }

    /// `Last landed 41m ago` — the mock's own phrasing for the empty tile.
    private static func lastLanded(_ snapshot: WidgetSnapshot, at date: Date) -> String? {
        guard let finished = snapshot.lastSettledRun?.finishedAtMillis else { return nil }
        let end = Date(timeIntervalSince1970: Double(finished) / 1000)
        return "Last landed \(formatAgo(max(0, date.timeIntervalSince(end))))"
    }

    private static func monthSpend(_ snapshot: WidgetSnapshot) -> String? {
        guard let spend = snapshot.spendThisMonth else { return nil }
        let period = snapshot.budgets.first?.period
        let amount = Money.format(spend.spentCents)
        return period.map { "\(amount) spent · \($0)" } ?? "\(amount) spent"
    }

    private static func idleDot(_ snapshot: WidgetSnapshot) -> DotState {
        if snapshot.hasBreachedBudget || !snapshot.attention.isEmpty { return .warn }
        return snapshot.fleet.reachable > 0 ? .ok : .none
    }

    /// The contract carries a display name (`"Gemini"`); a deep link needs an id
    /// (`gemini`). Where the two can be reconciled through the provider table
    /// they are, so the link the widget emits is the one the app routes on.
    static func providerId(_ provider: String) -> String {
        let normalised = provider.lowercased().replacingOccurrences(of: " ", with: "")
        if ProviderId(rawValue: normalised) != nil { return normalised }
        return normalised
    }

    static func providerLabel(_ provider: String) -> String {
        let normalised = provider.lowercased().replacingOccurrences(of: " ", with: "")
        guard let id = ProviderId(rawValue: normalised) else { return provider }
        return Providers.descriptor(id).label
    }
}

public extension RunProgressView {
    /// `4m 12s`, `1h 2m` — the terminal card's phrasing, distinct from `clock`
    /// because a stopped run states a duration in words rather than showing a
    /// running counter.
    var elapsedWords: String {
        let total = max(0, Int(elapsed))
        if total < 60 { return "\(total)s" }
        let minutes = total / 60
        if minutes < 60 { return "\(minutes)m \(total % 60)s" }
        return "\(minutes / 60)h \(minutes % 60)m"
    }
}
