import Foundation
import DossierKit

/// Where a `WidgetSnapshot` comes from, as a seam.
///
/// `WidgetSnapshotReader` reads a file out of an App Group container, so a suite
/// that used the concrete type could only ever exercise the case this phone is
/// actually in — no group, no file, nothing to read. The three outcomes are
/// genuinely different decisions and all three are worth asserting.
protocol SnapshotReading: Sendable {
    func load() -> (snapshot: WidgetSnapshot, outcome: WidgetSnapshotReader.Outcome)
}

extension WidgetSnapshotReader: SnapshotReading {}

/// How the Live Activity loop is scheduled. A seam, so the suite never waits
/// thirty seconds to find out whether the ticker ticks — the same arrangement
/// the Mac's `TickScheduling` has, and for the same reason.
@MainActor
protocol ActivityTickScheduling: AnyObject {
    func start(every interval: TimeInterval, _ body: @escaping @MainActor () -> Void)
    func stop()
}

/// The real one: a `RunLoop` timer on the common modes.
///
/// `.common` rather than `.default` because a timer on the default mode stops
/// firing while the user is dragging a scroll view — and someone watching a run
/// land is exactly the person most likely to be doing that.
@MainActor
final class RunLoopActivityScheduler: ActivityTickScheduling {
    private var timer: Timer?

    func start(every interval: TimeInterval, _ body: @escaping @MainActor () -> Void) {
        stop()
        let timer = Timer(timeInterval: interval, repeats: true) { _ in
            Task { @MainActor in body() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }
}

/// `LiveActivityDriver`'s caller — the thing `DOS-push-transport` §9.1 said was
/// missing.
///
/// ## Thirty seconds, not five
///
/// The Mac ticks every five because it is the writer: it is deciding, spawning
/// and journalling. This phone is not the writer in the common case — a run
/// dispatched to a Mac is updated by `apps/api` over APNs — so this loop is not
/// how the Activity gets its content. It exists for the two watchdogs, which
/// measure a *deadline* rather than a change, and `ActivityLifecycle.staleWindow`
/// is the interval at which a surface starts stating that its data is old.
/// Polling faster would burn a phone's battery to notice a five-minute deadline
/// sooner.
///
/// ## Only while the scene is active
///
/// A backgrounded app gets no `RunLoop` time worth having, and asking for it
/// would need a background mode this app deliberately does not declare
/// (`App.swift` says so about remote notifications, for the same reason). The
/// server ends Activities remotely, which is the path that works while the phone
/// is in a pocket; this is the local belt for while someone is looking.
///
/// **It is inert today**, and provably: the App Group is unprovisioned, so the
/// driver's own guard returns before any directive is applied. That is stated
/// rather than worked around — see `LiveActivityDriver`.
@available(iOS 16.2, *)
@MainActor
final class LiveActivityTicker: ObservableObject {
    /// `ActivityLifecycle.staleWindow` — 30 seconds.
    static let interval: TimeInterval = ActivityLifecycle.staleWindow

    private let driver: LiveActivityDriver
    private let scheduler: any ActivityTickScheduling
    private let interval: TimeInterval

    /// Both collaborators default to `nil` and are built in the body rather than
    /// in the parameter list. A default argument is evaluated in the *caller's*
    /// isolation, and these two are main-actor types — so a default of
    /// `LiveActivityDriver()` makes this initialiser uncallable from anywhere
    /// that is not already on the main actor, which includes a `@StateObject`
    /// declaration in an `App`.
    init(
        driver: LiveActivityDriver? = nil,
        scheduler: (any ActivityTickScheduling)? = nil,
        interval: TimeInterval = LiveActivityTicker.interval
    ) {
        self.driver = driver ?? LiveActivityDriver()
        self.scheduler = scheduler ?? RunLoopActivityScheduler()
        self.interval = interval
    }

    private(set) var isRunning = false

    /// Reconciles once, then keeps reconciling.
    ///
    /// The immediate pass is what handles the case this whole loop is for: an
    /// app returning to the foreground after the run it was showing has been
    /// over for ten minutes should not wait another thirty seconds to notice.
    func start() {
        guard !isRunning else { return }
        isRunning = true
        Task { await driver.reconcile() }
        scheduler.start(every: interval) { [driver] in
            Task { await driver.reconcile() }
        }
    }

    func stop() {
        guard isRunning else { return }
        isRunning = false
        scheduler.stop()
    }

    /// Started while the scene is active, stopped otherwise. `.inactive` stops
    /// too: it is the state during an app switcher or an incoming call, and
    /// there is nothing to reconcile for a screen nobody is looking at.
    func scenePhaseChanged(to phase: ScenePhaseState) {
        switch phase {
        case .active: start()
        case .inactive, .background: stop()
        }
    }

    /// The three cases of SwiftUI's `ScenePhase`, mirrored so the decision can be
    /// asserted without a scene.
    enum ScenePhaseState: Equatable, Sendable {
        case active
        case inactive
        case background
    }
}
