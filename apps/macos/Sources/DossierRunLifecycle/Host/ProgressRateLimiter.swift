import Foundation

/// This Mac's own budget against the progress route's declared ceiling.
///
/// `apps/api/src/runs/runs.controller.ts` throttles `POST /v1/runs/:id/progress`
/// at `{ limit: 240, ttl: 60_000 }`, and `DeviceThrottlerGuard` keys it on
/// `device:<id>` — so 240 a minute is the whole of this Mac's allowance for this
/// route, shared by every run it is executing.
///
/// A delta bounds the common case and not the worst one. `HostTicker.interval`
/// is five seconds, so a run whose panel members flip state independently can
/// change on most ticks: twelve posts a minute per run, and twenty concurrent
/// runs would breach the ceiling on their own.
///
/// ## Full means dropped, never queued
///
/// A queue that drains after the window delivers a description of the run's
/// past — and an in-memory one dies with the process, which is the trade
/// `DOS-push-transport` §9.3 refused for the same class of problem. Each report
/// carries its run's whole member set, so the next report that gets through
/// carries everything the dropped one would have said. Dropping costs
/// freshness; queueing would cost truth.
public final class ProgressRateLimiter {

    /// The route's own number, and the only place this file states one.
    public static let routeCeilingPerMinute = 240

    private let ceiling: Int
    private let window: TimeInterval
    /// Send times, oldest first. Bounded by `ceiling`, because nothing is
    /// recorded once the window is full.
    private var sends: [Date] = []

    public init(
        ceiling: Int = ProgressRateLimiter.routeCeilingPerMinute,
        window: TimeInterval = 60
    ) {
        self.ceiling = ceiling
        self.window = window
    }

    /// May one more report go out now? Records the send when it may.
    ///
    /// `now` is supplied rather than read, so the window is asserted in
    /// microseconds instead of waited for.
    public func permit(now: Date) -> Bool {
        // A clock that went backwards would otherwise strand every recorded send
        // in the future and refuse for a full window.
        sends.removeAll { now.timeIntervalSince($0) >= window || $0 > now }
        guard sends.count < ceiling else { return false }
        sends.append(now)
        return true
    }

    /// How many more this window has room for. Reported so the host can say it
    /// was rate-limited rather than merely quiet.
    public func remaining(now: Date) -> Int {
        let live = sends.filter { now.timeIntervalSince($0) < window && $0 <= now }
        return max(0, ceiling - live.count)
    }
}
