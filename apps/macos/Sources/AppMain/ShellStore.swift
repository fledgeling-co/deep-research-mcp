import AppKit
import Combine
import Foundation
import AppCore
import DossierKit
import DossierRunLifecycle
import DossierRunners
import DossierUI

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
    /// Reports already on this Mac. Re-read on the same tick as the status file,
    /// because a run that lands writes both.
    @Published private(set) var reports: ReportsModel
    /// The whole published snapshot, for the composer: it needs the runner rows
    /// the host measured and the fleet, neither of which the popover model carries.
    @Published private(set) var snapshot: StatusSnapshot
    /// Keys & budgets, built from what this Mac holds and what the host published.
    ///
    /// Until this existed `RootWindow` always received `KeysBudgetsModel(rows:
    /// [])`, whose `isEmpty` is `true`, so the section always fell through to the
    /// shell's empty state — the screen `DOS-keys-budgets` built had no caller
    /// and the `Set a budget` control inside it was unreachable.
    @Published private(set) var keysBudgets: KeysBudgetsModel
    /// Surfaced so a failed intent write is visible rather than silently swallowed.
    @Published private(set) var lastIntentError: String?

    let settings: ShellSettings
    /// Backed by `UserDefaults` like `settings`. The toggle's OFF default lives in
    /// `CloudSyncSettings`, so an unwritten preference reads as off here too.
    let cloudSync: CloudSyncSettings
    /// This Mac's device credential — read, never fetched. The one reader the
    /// progress host, the local MCP host and the vault row all take, so there is
    /// one answer about whether this Mac is paired rather than three.
    let credential: DeviceCredential
    /// Where the host publishes how far a pairing has got. The shell only ever
    /// READS it, except for the optimistic acknowledgement in `record` below.
    private let pairingState: PairingState

    private let reader: StatusReader
    private let writer: IntentWriter
    /// Read-only by construction: `ReportLibrary` has no write API. The shell can
    /// list and open a report and can do nothing else to one.
    private let library: ReportLibrary
    /// This Mac's ceilings. Read here only so the budget editor can open on the
    /// threshold and period a person last chose; the **write** goes through an
    /// intent like every other control, and this object has no write path to it.
    private let budgetStore: BudgetLimitStore
    /// Masked presence, never key material. `ProviderKeyStore.presence` is the
    /// only API the shell touches — `secret(for:)` exists for the run path and is
    /// called by nothing here.
    private let keys: ProviderKeyStore
    private let now: () -> Date
    private var timer: AnyCancellable?
    private var terminationObserver: NSObjectProtocol?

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
    /// The same host the ticker advances, held so the composer can ask it what a
    /// press would be decided against. Reading it is not a hole in the file
    /// contract: `standings()` is a pure derivation over records the host already
    /// owns, and nothing here can write through it.
    private let host: RunHost

    /// The local `dossier-app-mcp` server, when the person has asked for one.
    ///
    /// Owned here for `ticker`'s reason and in `ticker`'s position: the shell
    /// still reads `status.json` and writes intents, and this is a separate
    /// object that happens to share the process. The Settings toggle writes a
    /// preference; `apply()` is what reconciles it.
    private let agentHost: AppMCPHostController

    /// What the agent-mode row draws.
    @Published private(set) var agentMode: AppMCPHostController.Presentation = .off
    /// Whether this Mac can prove who it is, re-read on the same tick as the
    /// status file.
    ///
    /// Published rather than read in a view body: `state` is a Keychain lookup,
    /// and a `SecItemCopyMatching` on every SwiftUI re-render is synchronous IO on
    /// the render path. `SettingsView` already moved the skill digest out of
    /// `init` for that reason; this keeps the same rule for a cheaper call, and
    /// it puts the credential's position where every other thing a view reads
    /// already lives.
    @Published private(set) var credentialState: DeviceCredentialState = .absent
    /// What the Fleet section's pairing panel draws, re-resolved on the same tick.
    ///
    /// Both halves of it are cheap reads of state this Mac already holds — the
    /// Keychain lookup `credentialState` already rides, and an in-memory phase the
    /// host publishes — so a Mac that finishes pairing while the window is open
    /// corrects itself within five seconds rather than at the next launch.
    @Published private(set) var pairing: PairingPanelModel =
        PairingPanelModel(state: .unpaired, offersPairing: true, pairingIsEnabled: true)
    /// The last line the local server printed. Diagnostics from a listening
    /// server, never the output of an executing run — so the row shows it as
    /// mono faint and not as the dark terminal block.
    @Published private(set) var agentDiagnostic: String?

    /// Five seconds, matching lifeline's cadence; the 30-second freshness window is
    /// six missed ticks, which is long enough not to flicker and short enough that a
    /// dead writer is visible within half a minute.
    static let pollInterval: TimeInterval = 5

    init(
        reader: StatusReader = StatusReader(),
        writer: IntentWriter = IntentWriter(),
        library: ReportLibrary = ReportLibrary(),
        settings: ShellSettings = ShellSettings(store: UserDefaultsKeyValueStore()),
        cloudSync: CloudSyncSettings = CloudSyncSettings(store: UserDefaultsKeyValueStore()),
        credential: DeviceCredential = .shared,
        pairingState: PairingState = .shared,
        // `pairing:` is what gives `Intent.Kind.pairThisMac` somewhere to go. Without
        // it the router consumes the intent and names it as owned elsewhere, which is
        // correct behaviour for a host with no pairing and silent death for this one.
        host: RunHost = RunHost.budgeted(pairing: .live()),
        budgetStore: BudgetLimitStore = BudgetLimitStore(),
        keys: ProviderKeyStore = ProviderKeyStore(),
        agentHost: AppMCPHostController? = nil,
        now: @escaping () -> Date = { Date() }
    ) {
        self.reader = reader
        self.writer = writer
        self.library = library
        self.settings = settings
        self.cloudSync = cloudSync
        self.credential = credential
        self.pairingState = pairingState
        self.budgetStore = budgetStore
        self.keys = keys
        self.now = now
        self.host = host
        self.ticker = HostTicker(host: host)
        self.agentHost = agentHost ?? AppMCPHostController(
            supervisor: AppMCPHostSupervisor(spawner: SystemProcessSpawner()),
            settings: settings,
            // Read at start time, not captured: a Mac paired after launch does
            // not have to be relaunched, and neither does one whose credential
            // the fleet has just turned down.
            //
            // The endpoint closure reads `UserDefaults` rather than `settings`,
            // which is not `Sendable` — the trade `RunProgressReporter.cloud()`
            // already makes, over the same key and the same default, so a change
            // to the endpoint field reaches here too.
            hostSettings: {
                AppMCPHostController.hostSettings(credential: credential) {
                    UserDefaults.standard.string(forKey: ShellSettings.Key.endpoint)
                        ?? ShellSettings.endpointDefault
                }
            }
        )
        let load = reader.load()
        popover = PopoverModel.make(from: load, now: now())
        menuBarState = MenuBarState.resolve(load.snapshot)
        // Unloaded until `start()`. Constructing the model from the library here
        // would put a directory walk in an initialiser that runs before the
        // window exists.
        reports = .unloaded
        snapshot = load.snapshot
        keysBudgets = KeysBudgetsModel.build(
            presence: keys.presence(for: ProviderDescriptorLite.all),
            budgets: load.snapshot.budgets
        )
        credentialState = credential.state
        pairing = PairingPanelModel.resolve(
            hasCredential: credential.hasStoredCredential,
            phase: pairingState.current,
            fleetId: pairingState.lastFleetId
        )
    }

    func start() {
        // The host first: it recovers every run from the journal and publishes
        // once, so the first read below sees the truth rather than a stale file
        // or none at all.
        ticker.start()
        agentHost.observe { [weak self] state in
            Task { @MainActor in
                self?.agentMode = state
                self?.agentDiagnostic = self?.agentHost.lastOutputLine
            }
        }
        agentHost.apply()
        // Quitting is not the same as closing a window, and with "keep running
        // when the window is closed" on — the default — `stop()` may never be
        // reached any other way. Observed here rather than in
        // `ShellAppDelegate`, which holds no reference to this object and is
        // deliberately the app's lifecycle policy and nothing else.
        terminationObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification, object: nil, queue: .main
        ) { [weak self] _ in
            self?.agentHost.stop()
        }
        refresh()
        timer = Timer.publish(every: Self.pollInterval, on: .main, in: .common)
            .autoconnect()
            .sink { [weak self] _ in self?.refresh() }
    }

    func stop() {
        ticker.stop()
        // Before the timer, and unconditionally. A Node process left holding
        // port 8788 makes the next launch fail to bind, for a reason that looks
        // nothing like the cause.
        agentHost.stop()
        timer?.cancel()
        timer = nil
        if let terminationObserver {
            NotificationCenter.default.removeObserver(terminationObserver)
            self.terminationObserver = nil
        }
    }

    /// The Settings toggle wrote the preference; this reconciles what is running
    /// with it. Idempotent, so pressing it twice is not two servers.
    func applyAgentMode() {
        agentHost.apply()
        agentMode = agentHost.state
    }

    /// The MCP client entry for this machine's server, on the pasteboard.
    ///
    /// Offered only while listening, because a snippet naming an endpoint that
    /// is not answering is a support ticket. Built by `AppMCPHostPlan`, which
    /// carries the access token — the server requires one
    /// (`DOSSIER_APP_MCP_HTTP_TOKENS`), and the snippet this replaced had no
    /// `Authorization` header at all, so pasting it produced a client the server
    /// refuses.
    ///
    /// It never carries the device credential; that is the deployment secret and
    /// an agent has no use for one. Now structurally rather than by care at this
    /// call site: the builder has no parameter it could occupy.
    func copyAgentConfig() {
        guard case let .listening(endpoint) = agentMode else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(
            AppMCPHostPlan.clientConfigJSON(endpoint: endpoint, token: credential.accessToken()),
            forType: .string
        )
    }

    func refresh() {
        let load = reader.load()
        popover = PopoverModel.make(from: load, now: now())
        menuBarState = MenuBarState.resolve(load.snapshot)
        reports = ReportsModel(
            listing: library.list(),
            // The status file's own flag. A report on this Mac is readable
            // either way, so this only heads the list with a notice.
            isOffline: !load.snapshot.online,
            onDevice: library.isOnDevice
        )
        snapshot = load.snapshot
        // On the status file's tick, because the budget rows in it are what the
        // cards draw: a run that committed against a ceiling four seconds ago
        // moves this meter without anybody pressing anything. The Keychain read
        // rides the same tick for the reason `credentialState` does — it is
        // synchronous IO, and a view body is not where it belongs.
        keysBudgets = KeysBudgetsModel.build(
            presence: keys.presence(for: ProviderDescriptorLite.all),
            budgets: load.snapshot.budgets
        )
        // On the status file's tick, so a Mac paired — or unpaired, or rejected
        // — while the window is open corrects itself within five seconds rather
        // than at the next launch.
        credentialState = credential.state
        pairing = PairingPanelModel.resolve(
            hasCredential: credential.hasStoredCredential,
            phase: pairingState.current,
            fleetId: pairingState.lastFleetId
        )
    }

    // MARK: - The Reports section

    var reportsSurface: ReportsSurface {
        ReportsSurface(
            model: reports,
            reader: { [weak self] slug in self?.readerModel(for: slug) },
            download: { [weak self] slug in self?.downloadMarkdown(for: slug) },
            copyURL: { [weak self] slug in self?.copyURL(for: slug) }
        )
    }

    private func readerModel(for slug: String) -> ReportReaderModel? {
        guard let stored = try? library.stored(for: slug) else { return nil }
        return ReportReaderModel(report: stored, distilled: try? library.bytes(of: .distilled, for: slug))
    }

    /// Writes the report's source markdown where the person chose.
    ///
    /// Not an intent, unlike every control that could affect a run. This writes a
    /// file the user picked a location for, outside `~/.dossier` entirely, and
    /// routing it through the writer would mean a research process had to be
    /// alive for somebody to save a report they already have.
    private func downloadMarkdown(for slug: String) {
        let exporter = ReportExporter(library: library)
        let panel = NSSavePanel()
        panel.nameFieldStringValue = exporter.filename(for: slug)
        panel.canCreateDirectories = true
        panel.begin { [weak self] response in
            guard response == .OK, let url = panel.url else { return }
            do {
                try exporter.markdown(for: slug).write(to: url, options: .atomic)
                self?.lastIntentError = nil
            } catch {
                self?.lastIntentError = "Could not save the report: \(error)"
            }
        }
    }

    private func copyURL(for slug: String) {
        // Nil unless the stored value passed the scheme guard, so a
        // `javascript:` URL cannot reach the pasteboard even if one is on disk.
        guard let url = (try? library.stored(for: slug))?.url else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url, forType: .string)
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

    /// What a press in the composer would be decided against.
    ///
    /// The host's own answer, asked at read time rather than cached: a run that
    /// reserved its band ninety seconds ago has already moved this remainder,
    /// and a composer priced against a snapshot taken at launch would offer a
    /// run the dispatcher then refuses.
    ///
    /// This is not the shell forming an opinion about money. It asks the object
    /// that owns the ledger and renders the answer, exactly as it renders the
    /// budget rows the host publishes.
    var standings: [ProviderStanding] { host.standings() }

    /// What the budget editor opens on.
    ///
    /// The **ceiling** comes from the published status file, because that is the
    /// figure the card beside it is drawing and two numbers that disagree on one
    /// screen is worse than either being stale. The threshold and the period come
    /// from the store, because `StatusSnapshot.Budget` carries neither — it is a
    /// display row, and widening it to carry settings a person typed would make
    /// the status file a settings file.
    func budgetEditor(for descriptor: ProviderDescriptorLite) -> BudgetEditorModel {
        let row = keysBudgets.rows.first { $0.descriptor.id == descriptor.id }
        let stored = ProviderId(rawValue: descriptor.id).flatMap(budgetStore.stored(for:))
        return BudgetEditorModel(
            descriptor: descriptor,
            limitCents: row?.limitCents ?? 0,
            warnThreshold: stored?.warnThreshold ?? BudgetPosition.defaultWarnThreshold,
            periodResetLabel: row?.resetLabel ?? ""
        )
    }

    /// The fleet this launch joined, for the unpair sheet's title.
    ///
    /// Read through rather than published: it changes only when a pairing succeeds,
    /// which already forces a `refresh()`, and a second `@Published` copy of a value
    /// `PairingState` already owns is a second thing that can disagree about which
    /// fleet this Mac is in.
    var lastFleetId: String? { pairingState.lastFleetId }

    /// Leave the fleet.
    ///
    /// **Called directly rather than recorded as an intent, and the exception is
    /// argued rather than assumed.** `ShellStore`'s rule is that controls record
    /// intents and never execute, and it exists because a wedged or force-quit
    /// window must not damage work in flight — pairing obeys it because pairing is
    /// two HTTP requests. This is two Keychain deletes: synchronous, local, and
    /// incapable of blocking. `DeviceCredentialStore`'s own header already draws the
    /// line in the same place — *"it opens no socket, and `ShellStore`'s rule … is
    /// untouched by a Keychain lookup."*
    ///
    /// Routing it through `IntentRouter` would be strictly worse rather than merely
    /// heavier: the router runs on the five-second tick, so the credential would
    /// outlive the button press while the panel — which resolves from the same tick
    /// — went on saying paired. A person who unpaired would watch nothing happen.
    ///
    /// The phase returns to `.idle` so a refusal left over from an earlier pairing
    /// attempt does not survive as a notice on a panel that is now unpaired.
    /// `lastFleetId` is deliberately **not** cleared: the unpaired state names the
    /// fleet this launch just left, which is the only moment that is knowable.
    func unpairThisMac() {
        credential.clear()
        pairingState.publish(.idle)
        refresh()
    }

    /// Records what the person asked for. It does not perform it — that indirection
    /// is the whole point of the file contract.
    func record(_ kind: Intent.Kind, payload: [String: String] = [:]) {        do {
            try writer.record(kind, payload: payload)
            lastIntentError = nil
            // The one thing the shell publishes rather than reads, and it performs
            // nothing: the host can take up to a tick to pick the intent up, and a
            // button that looks unpressed for five seconds reads as a product that
            // did not hear it. `requested` is TRUE in that gap — we have asked — and
            // the host overwrites it with the step it is actually on. If the host
            // never picks it up the panel keeps saying "requested", which is still
            // true, rather than claiming progress that is not happening.
            if kind == .pairThisMac, case .idle = pairingState.current {
                pairingState.publish(.pairing(.requested))
            }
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
