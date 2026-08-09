import AppKit
import Combine
import Foundation
import AppCore
import DossierRunLifecycle

/// The app's single source of truth about what is happening, and the only thing in
/// the shell that touches the filesystem.
///
/// It **reads** the status file and **writes** intents, and it can do nothing else —
/// `StatusReader` has no write API and `IntentWriter` computes its own destination
/// (R7). A wedged or force-quit UI therefore cannot damage a run in flight; the
/// worst it can do is leave a file nobody reads.
@MainActor
final class ShellStore: ObservableObject {
    @Published private(set) var popover: PopoverModel
    @Published private(set) var menuBarState: MenuBarState
    /// The whole published snapshot, for the composer: it needs the runner rows
    /// the host measured and the fleet, neither of which the popover model carries.
    @Published private(set) var snapshot: StatusSnapshot
    /// Surfaced so a failed intent write is visible rather than silently swallowed.
    @Published private(set) var lastIntentError: String?

    let settings: ShellSettings
    /// Backed by `UserDefaults` like `settings`. The toggle's OFF default lives in
    /// `CloudSyncSettings`, so an unwritten preference reads as off here too.
    let cloudSync: CloudSyncSettings

    private let reader: StatusReader
    private let writer: IntentWriter
    private let now: () -> Date
    private var timer: AnyCancellable?

    /// The process that actually does the work.
    ///
    /// It lives here rather than in a launchd agent because the app already ships
    /// "keep running when the window is closed", which exists precisely so this
    /// process can behave as an agent. `RunHost` owns no timer and knows nothing
    /// about `RunLoop`, so moving it into an agent later replaces this property
    /// and changes nothing else.
    ///
    /// It is **not** a hole in the file contract. The shell still only reads
    /// `status.json` and writes intents; the host is a separate object that
    /// happens to share the process, and every path between them still goes
    /// through the two files.
    private let ticker: HostTicker

    /// Five seconds, matching lifeline's cadence; the 30-second freshness window is
    /// six missed ticks, which is long enough not to flicker and short enough that a
    /// dead writer is visible within half a minute.
    static let pollInterval: TimeInterval = 5

    init(
        reader: StatusReader = StatusReader(),
        writer: IntentWriter = IntentWriter(),
        settings: ShellSettings = ShellSettings(store: UserDefaultsKeyValueStore()),
        cloudSync: CloudSyncSettings = CloudSyncSettings(store: UserDefaultsKeyValueStore()),
        host: RunHost = RunHost(dispatcher: RunDispatcher(engine: RunEngine())),
        now: @escaping () -> Date = { Date() }
    ) {
        self.reader = reader
        self.writer = writer
        self.settings = settings
        self.cloudSync = cloudSync
        self.now = now
        self.ticker = HostTicker(host: host)
        let load = reader.load()
        popover = PopoverModel.make(from: load, now: now())
        menuBarState = MenuBarState.resolve(load.snapshot)
        snapshot = load.snapshot
    }

    func start() {
        // The host first: it recovers every run from the journal and publishes
        // once, so the first read below sees the truth rather than a stale file
        // or none at all.
        ticker.start()
        refresh()
        timer = Timer.publish(every: Self.pollInterval, on: .main, in: .common)
            .autoconnect()
            .sink { [weak self] _ in self?.refresh() }
    }

    func stop() {
        ticker.stop()
        timer?.cancel()
        timer = nil
    }

    func refresh() {
        let load = reader.load()
        popover = PopoverModel.make(from: load, now: now())
        menuBarState = MenuBarState.resolve(load.snapshot)
        snapshot = load.snapshot
    }

    /// The menu bar label cannot read the SwiftUI environment (see `MenuBarIcon`),
    /// so Reduce Motion is read from the workspace instead — the same switch, one
    /// layer down. Re-read on every tick so toggling it takes effect without a
    /// relaunch.
    var pulseStyle: PulseStyle {
        MotionPolicy.resolve(
            reduceMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        ).pulse
    }

    /// Records what the person asked for. It does not perform it — that indirection
    /// is the whole point of the file contract.
    func record(_ kind: Intent.Kind, payload: [String: String] = [:]) {
        do {
            try writer.record(kind, payload: payload)
            lastIntentError = nil
        } catch {
            lastIntentError = "Could not record the request: \(error)"
        }
        refresh()
    }
}

/// The app's lifecycle policy, and nothing else.
final class ShellAppDelegate: NSObject, NSApplicationDelegate {
    private let settings = ShellSettings(store: UserDefaultsKeyValueStore())

    func applicationDidFinishLaunching(_ notification: Notification) {
        // R2/R4 and the brief's settled open question: the app is ALWAYS `.regular`.
        // `.accessory` would hide the Dock icon, and an accessory app has no menus
        // at the top of the screen — which would delete the standard menus the owner
        // asked for as a co-equal surface. There is no setting that changes this.
        precondition(ActivationPolicyRule.alwaysRegular)
        NSApp.setActivationPolicy(.regular)
    }

    /// R4. With "keep running when the window is closed" on — the default — closing
    /// the last window leaves the app alive in the menu bar, still accepting jobs
    /// dispatched from a paired phone, and still holding whatever is in flight.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        TerminationPolicy.shouldTerminate(afterLastWindowClosed: settings.keepRunningWhenWindowClosed)
    }
}
