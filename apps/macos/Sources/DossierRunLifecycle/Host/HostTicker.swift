import Foundation

/// How a repeating tick is scheduled. A seam, so the suite never waits five
/// seconds to find out whether the ticker ticks.
public protocol TickScheduling: AnyObject {
    func start(every interval: TimeInterval, _ body: @escaping () -> Void)
    func stop()
}

/// The real one: a `RunLoop` timer on the common modes.
///
/// `.common` rather than `.default` is the whole reason this class exists rather
/// than a bare `Timer.scheduledTimer`. On the default mode a timer **stops firing
/// while a menu is open or a window is being dragged**, so the one product where
/// a person is most likely to be holding the menu bar open — watching a run — is
/// the one where retries would quietly stop happening.
public final class RunLoopTickScheduler: TickScheduling {
    private var timer: Timer?

    public init() {}

    public func start(every interval: TimeInterval, _ body: @escaping () -> Void) {
        stop()
        let timer = Timer(timeInterval: interval, repeats: true) { _ in body() }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    public func stop() {
        timer?.invalidate()
        timer = nil
    }
}

/// The only thing in this product that knows what a wall clock is.
///
/// `RunHost.tick(now:)` is a pure turn over supplied time; this is what supplies
/// it repeatedly. Keeping the two apart is what leaves the brief's open question
/// — app process or launchd agent — genuinely open: an agent replaces this file
/// and keeps the host.
public final class HostTicker {
    /// Five seconds, which is `ShellStore.pollInterval` and
    /// `RunDispatcher.defaultProgressInterval`.
    ///
    /// A third cadence would mean a retry that fired becoming visible up to two
    /// intervals later, for no benefit — the shell cannot read faster than it
    /// polls, and the journal cannot be appended to faster than the throttle.
    public static let interval: TimeInterval = 5

    private let host: RunHost
    private let scheduler: TickScheduling
    private let interval: TimeInterval

    public init(
        host: RunHost,
        scheduler: TickScheduling = RunLoopTickScheduler(),
        interval: TimeInterval = HostTicker.interval
    ) {
        self.host = host
        self.scheduler = scheduler
        self.interval = interval
    }

    /// Recovers, publishes, ticks once, and then keeps ticking.
    ///
    /// The immediate tick is not impatience. Without it, an app launched with an
    /// intent already waiting — the ⌘N a person pressed on the last launch, or a
    /// run parked overnight — would sit for five seconds doing nothing visible,
    /// which reads exactly like a product that did not hear the button.
    public func start() {
        host.start()
        host.tick()
        scheduler.start(every: interval) { [host] in host.tick() }
    }

    public func stop() {
        scheduler.stop()
    }
}
