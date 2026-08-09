import Foundation

/// Did the Mac sleep, and for how long.
///
/// ## The defect this exists to prevent
///
/// macOS sleep suspends the machine. A spawned CLI survives it and carries on
/// when the machine wakes — but `RunSettler` marks a run `stalled` after fifteen
/// minutes with no forward progress, and a Mac that slept for eight hours wakes
/// with every live run's `lastProgressAt` eight hours stale.
///
/// Every one of those runs would settle `stalled`, raise the menu bar and end a
/// Live Activity, for runs that are alive and about to report. That is *"a run
/// reporting a terminal state having lost work"* — the exact defect
/// `DOS-run-lifecycle` was written against — arriving through a side door. The
/// brief names this as the case the whole fleet metaphor rests on.
///
/// ## How it is detected
///
/// Two clocks disagree across a sleep, and the size of the disagreement is the
/// sleep. Wall time (`Date`) advances while the machine is asleep; Darwin's
/// uptime clock (`mach_absolute_time`, behind `DispatchTime`) does not. Both are
/// parameters rather than read inside, so this is asserted without sleeping
/// anything.
///
/// ## What a false positive costs
///
/// A large NTP correction moves wall time without moving uptime and reads as a
/// sleep. The consequence is that the stall window restarts — a run gets fifteen
/// more minutes to report. That is the cheap direction to be wrong in, which is
/// why the threshold is a minute rather than a second: ordinary scheduling jitter
/// never reaches it, and the one failure it can cause is patience.
public final class SleepDetector: @unchecked Sendable {
    /// A minute. Below this, a divergence is scheduling jitter rather than sleep.
    public static let defaultThreshold: TimeInterval = 60

    private let threshold: TimeInterval
    private let lock = NSLock()
    private var last: (wall: Date, uptime: TimeInterval)?

    public init(threshold: TimeInterval = SleepDetector.defaultThreshold) {
        self.threshold = threshold
    }

    /// The uptime clock, which stops while the machine is asleep.
    public static func uptime() -> TimeInterval {
        Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
    }

    /// How long the machine slept since the last observation, or nil.
    ///
    /// The first call establishes a baseline and reports nothing — there is no
    /// previous reading to diverge from, and inventing one would report a sleep
    /// every time the app started.
    public func observe(now: Date, uptime: TimeInterval) -> TimeInterval? {
        lock.lock()
        defer { lock.unlock() }

        guard let previous = last else {
            last = (now, uptime)
            return nil
        }
        last = (now, uptime)

        let wall = now.timeIntervalSince(previous.wall)
        let awake = uptime - previous.uptime
        let slept = wall - awake

        // A negative result means wall time moved backwards, which is a clock
        // correction rather than a sleep, and restarting a stall window for one
        // would be acting on a number that describes nothing.
        guard slept > threshold else { return nil }
        return slept
    }
}
