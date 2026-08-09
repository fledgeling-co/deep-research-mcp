import Foundation
import AppCore
import DossierRunners

/// Which engines this Mac can start, measured rarely and published often.
///
/// The composer's picker needs this and the shell may not go and find out: probing
/// means running `claude --version`, and a UI that spawns probes is a UI that can
/// hang on a wedged binary. So the host probes.
///
/// **The cadence is the whole of this type.** The host ticks every five seconds
/// and probing six binaries every tick would run seventy-two `--version`
/// subprocesses a minute for an answer that changes when somebody installs
/// something. Thirty seconds is six ticks — long enough to cost nothing, short
/// enough that signing into a CLI shows up in the picker while you are still
/// looking at it.
///
/// Staleness is not a correctness problem here, and that is by design rather than
/// by luck: `RunnerGuard` re-probes immediately before every spawn (CP §6.14), so
/// a runner that dies inside the window is refused at dispatch with a stated
/// reason rather than spawned blindly. This cache decides what a picker *offers*,
/// never what actually runs.
public final class RunnerAvailabilityCache: @unchecked Sendable {
    /// Six ticks.
    public static let refreshInterval: TimeInterval = 30

    private let probe: @Sendable () -> [RunnerStatus]
    private let refreshInterval: TimeInterval
    private let lock = NSLock()
    private var lastProbedAt: Date?
    private var cached: [StatusSnapshot.RunnerOption] = []

    public init(
        probe: @escaping @Sendable () -> [RunnerStatus] = { RunnerProbe().probeAll() },
        refreshInterval: TimeInterval = RunnerAvailabilityCache.refreshInterval
    ) {
        self.probe = probe
        self.refreshInterval = refreshInterval
    }

    /// The rows to publish. Probes on the first call so the composer is never
    /// empty at launch, then at most once per interval.
    public func options(now: Date) -> [StatusSnapshot.RunnerOption] {
        lock.lock()
        defer { lock.unlock() }

        if let last = lastProbedAt, now.timeIntervalSince(last) < refreshInterval {
            return cached
        }
        // Stamped BEFORE the probe rather than after. A probe can take seconds on
        // a loaded machine — `versionProbeTimedOut` exists because it does — and
        // stamping after would measure the interval from when the slow probe
        // finished, so a machine slow enough to time out would be probed
        // continuously, which is the state it is least able to afford.
        lastProbedAt = now
        cached = RunnerProjection.options(for: probe())
        return cached
    }

    /// Forces the next `options` call to probe. For the moment a person does
    /// something that could change the answer — installing the skill, signing in.
    public func invalidate() {
        lock.lock()
        defer { lock.unlock() }
        lastProbedAt = nil
    }
}
