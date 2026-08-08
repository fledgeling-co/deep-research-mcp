import Foundation

/// When a widget refreshes, and why it mostly does not need to.
///
/// WidgetKit's reload budget is small — tens of reloads a day for all of an
/// app's widgets together. The naive design polls, exhausts the budget by
/// lunchtime, and then shows a frozen clock, which is the stuck-Activity failure
/// wearing a different hat.
///
/// One observation avoids it. **Everything these surfaces render is derivable
/// from `startedAt` and `updatedAt`**: elapsed time, staleness, and — because
/// `ActivityLifecycle`'s watchdogs are measured on the reader's clock — whether
/// the run should still be shown as running at all. So a single reload can emit
/// a *series* of entries that are already correct for the next half hour.
///
/// The consequence worth stating: a widget whose writer has died still turns
/// itself into the stopped state on schedule, from entries computed while the
/// writer was alive. Nobody has to be around to tell it.
public enum WidgetTimeline {

    /// Minute resolution is all any of these surfaces render — the small widget
    /// shows `12:04` at 26px and the accessory circular at 13px. A per-second
    /// timeline would be sixty times the entries for a number nobody can read
    /// changing.
    public static let liveStep: TimeInterval = 60

    /// How far ahead a live run is pre-computed. One reload per half hour is
    /// comfortably inside the budget even for a run at the top of the 4–60
    /// minute range.
    public static let liveHorizon: TimeInterval = 30 * 60

    /// Nothing is running, so nothing changes on its own. The app reloads this
    /// widget the moment a run starts; this is only the backstop.
    public static let idleReload: TimeInterval = 60 * 60

    public struct Plan: Sendable, Equatable {
        /// The dates to compute entries for, ascending, `now` first.
        public let dates: [Date]
        /// When WidgetKit should ask for a new timeline.
        public let reload: Date

        public init(dates: [Date], reload: Date) {
            self.dates = dates
            self.reload = reload
        }
    }

    /// The plan for a snapshot.
    ///
    /// A live run gets a minute-by-minute series to the horizon. Anything else
    /// gets one entry and a lazy reload, because a resting surface that
    /// re-rendered every minute would spend the budget saying the same thing.
    public static func plan(for snapshot: WidgetSnapshot, now: Date) -> Plan {
        guard let run = snapshot.liveRun,
              case .live = ActivityLifecycle.phase(
                  of: run, snapshotUpdatedAtMillis: snapshot.updatedAtMillis, now: now
              )
        else {
            return Plan(dates: [now], reload: now.addingTimeInterval(idleReload))
        }

        let steps = Int(liveHorizon / liveStep)
        let dates = (0...steps).map { now.addingTimeInterval(Double($0) * liveStep) }
        return Plan(dates: dates, reload: now.addingTimeInterval(liveHorizon))
    }

    /// The paper entries for a plan — what a `TimelineProvider` hands to
    /// WidgetKit.
    public static func paperEntries(
        for snapshot: WidgetSnapshot, family: PaperFamily, now: Date
    ) -> (entries: [PaperEntry], reload: Date) {
        let plan = plan(for: snapshot, now: now)
        return (plan.dates.map { WidgetEntries.paper(snapshot, family: family, at: $0) },
                plan.reload)
    }

    public static func accessoryEntries(
        for snapshot: WidgetSnapshot, family: AccessoryFamily, now: Date
    ) -> (entries: [AccessoryEntry], reload: Date) {
        let plan = plan(for: snapshot, now: now)
        return (plan.dates.map { WidgetEntries.accessory(snapshot, family: family, at: $0) },
                plan.reload)
    }

    /// Reloads per day if a run were live continuously — the number the budget
    /// is actually spent in. Exposed so the test can assert it rather than
    /// asserting a horizon constant that says nothing on its own.
    public static var reloadsPerDayWhileLive: Double {
        (24 * 60 * 60) / liveHorizon
    }
}
