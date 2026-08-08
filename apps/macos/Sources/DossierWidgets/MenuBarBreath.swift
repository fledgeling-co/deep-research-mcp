import Foundation
import AppCore
import DossierKit

/// When the menu bar mark breathes.
///
/// **The menu bar icon is the Mac's Live Activity** (DOS-widgets brief,
/// APPS-00, DESIGN.md §5 — it is the only animated thing in the product). That
/// makes it subject to the same failure: a mark still breathing an hour after
/// the run died says "work is happening" when nothing is.
///
/// `MenuBarState.resolve(_:)` in `AppCore` reads `snapshot.hasLiveRun`, which is
/// a plain read of the run's state field. If the writer dies mid-run the field
/// stays `running` for ever and the mark breathes for ever. This applies the
/// widgets' watchdogs to the same decision, so the menu bar and the widget stop
/// at the same moment rather than disagreeing on the same screen.
///
/// It does not modify `AppCore`. The attention rule, the breathing rule and the
/// state enum are all still the shell's; this only decides whether a run counts
/// as live, using the one deadline the widgets already use.
public enum MenuBarBreath {

    public static func resolve(_ snapshot: StatusSnapshot, now: Date) -> MenuBarState {
        // Attention still wins, unchanged: the breath tells you work is
        // happening, which you already assumed, while the dot tells you
        // something needs you.
        if snapshot.needsAttention { return .attention }
        return hasGenuinelyLiveRun(snapshot, now: now) ? .running : .idle
    }

    /// A run counts as live only if it is live *and* inside both deadlines.
    ///
    /// The two catch different deaths, and the second is the one a freshness
    /// check cannot see: a writer that keeps talking about a run that is wedged.
    public static func hasGenuinelyLiveRun(_ snapshot: StatusSnapshot, now: Date) -> Bool {
        guard !snapshot.liveRuns.isEmpty else { return false }

        if snapshot.updatedAt > 0 {
            let written = Date(timeIntervalSince1970: Double(snapshot.updatedAt) / 1000)
            let age = now.timeIntervalSince(written)
            if age > ActivityLifecycle.stallDeadline { return false }
        }

        return snapshot.liveRuns.contains { run in
            let started = Date(timeIntervalSince1970: Double(run.startedAt) / 1000)
            return now.timeIntervalSince(started) <= ActivityLifecycle.absoluteCeiling
        }
    }
}
