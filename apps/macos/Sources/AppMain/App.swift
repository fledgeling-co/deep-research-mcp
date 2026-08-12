import SwiftUI
import AppCore
import DossierRunLifecycle
import DossierTypefaces
import DossierUI

/// Two co-equal surfaces, by owner instruction.
///
/// A Dock app with a real `NavigationSplitView` window and the standard macOS menu
/// set, **and** a `MenuBarExtra` whose content is a functional panel rather than a
/// menu of links into the window (R1, R2). Closing the window does not close the
/// app unless the person has asked for that (R4).
@main
struct DossierApp: App {
    @NSApplicationDelegateAdaptor(ShellAppDelegate.self) private var delegate
    @StateObject private var store = ShellStore()
    @State private var selection: ShellSection = SectionCatalog.default

    private static let mainWindowID = "dossier.main"

    /// The bundled faces go in before any scene is built.
    ///
    /// `BundledFontAvailability` would register lazily on its first query anyway,
    /// but that makes the first drawn frame depend on which view asked first. Doing
    /// it here means every surface — window, menu bar popover, previews — starts
    /// from the same state. Idempotent, so the lazy path costs nothing after this.
    init() {
        BundledTypefaces.register()
    }

    var body: some Scene {
        WindowGroup(id: Self.mainWindowID) {
            ThemedContainer(preference: store.settings.appearance) {
                RootWindow(
                    selection: $selection,
                    settings: store.settings,
                    sync: store.cloudSync,
                    // The Keys section had no caller for this and always fell
                    // through to the shell's empty state, so the screen
                    // `DOS-keys-budgets` built was unreachable and the control
                    // that produces a ceiling opened nothing.
                    keysBudgets: store.keysBudgets,
                    reports: store.reportsSurface,
                    snapshot: store.snapshot,
                    standings: store.standings,
                    // The Fleet section's pairing panel. Without this the section
                    // draws only the shell's empty state, and `DeviceCredential.adopt`
                    // keeps the no-caller-outside-its-own-suite status that made three
                    // shipped features dormant.
                    pairing: store.pairing,
                    // The fleet this launch joined, for the unpair sheet's title.
                    // Nil after a relaunch — `PairingState.lastFleetId` is memory
                    // only, so the sheet asks the plain question rather than naming
                    // a fleet it would have to invent.
                    fleetId: store.lastFleetId,
                    budgetEditor: { store.budgetEditor(for: $0) },
                    // Not `record`. Unpair is two Keychain deletes rather than a
                    // network call, and routing it through the intent tick would
                    // leave the credential alive for up to five seconds after the
                    // person pressed the button (`spec-DOS-mac-unpair` D1).
                    onUnpair: { store.unpairThisMac() },
                    onIntent: { store.record($0, payload: $1) }
                )
            }
            .onAppear { store.start() }
        }
        .defaultSize(
            width: WindowMetrics.windowDefaultWidth,
            height: WindowMetrics.windowDefaultHeight
        )
        .commands { ResearchCommands(store: store, selection: $selection) }

        // A real panel, not a menu: `.window` style is what makes the popover a
        // surface in its own right (R1).
        MenuBarExtra {
            MenuBarPanel(store: store, mainWindowID: Self.mainWindowID)
        } label: {
            // Deliberately NOT wrapped in ThemedContainer. A MenuBarExtra label is
            // rendered into an NSStatusItem, and a label that reads the environment
            // or holds @State renders as nothing — the app then has no menu bar
            // presence at all and nothing says so. Measured on this app.
            MenuBarIcon(state: store.menuBarState, pulse: store.pulseStyle)
        }
        .menuBarExtraStyle(.window)

        // The app menu's Settings item and its conventional ⌘, come from this scene
        // existing at all (R2).
        Settings {
            ThemedContainer(preference: store.settings.appearance) {
                SettingsView(
                    settings: store.settings,
                    sync: store.cloudSync,
                    account: store.snapshot.account,
                    vault: store.snapshot.vault,
                    vaultRefusal: VaultDisclosure.depositRefusal(
                        credential: store.credentialState
                    ),
                    agentMode: AgentModeStatus.resolve(store.agentMode),
                    agentSourceLabel: nil,
                    agentDiagnostic: store.agentDiagnostic,
                    onIntent: { store.record($0, payload: $1) },
                    onAgentModeChange: { _ in store.applyAgentMode() },
                    onCopyAgentConfig: { store.copyAgentConfig() }
                )
            }
            .frame(width: 620, height: 460)
        }
    }
}

/// `DossierUI` draws views and does not import `DossierRunLifecycle`, which is
/// the target that spawns processes. The two enums are therefore separate and
/// this is the seam between them — one switch, in the app that already depends
/// on both, rather than a UI target that can reach a process spawner.
enum AgentModeStatus {
    static func resolve(_ state: AppMCPHostController.Presentation) -> AgentModeRow.Status {
        switch state {
        case .off: .off
        case .starting: .starting
        case let .listening(endpoint): .listening(endpoint: endpoint)
        case let .unavailable(reason): .unavailable(reason: reason)
        }
    }
}

/// The popover's contents, wired to the two things the shell can actually do:
/// record an intent, and open its own window.
private struct MenuBarPanel: View {
    @ObservedObject var store: ShellStore
    @Environment(\.openWindow) private var openWindow

    let mainWindowID: String

    var body: some View {
        ThemedContainer(preference: store.settings.appearance) {
            PopoverView(
                model: store.popover,
                // "Start research" from a 360pt popover cannot collect a question,
                // a runner and a depth, and an intent with none of those is not a
                // request — which is exactly why nothing could be started before
                // this feature. So it opens the composer rather than recording an
                // empty intent that the host would have to refuse.
                onStartResearch: { openComposer() },
                onOpenWindow: {
                    openWindow(id: mainWindowID)
                    NSApp.activate(ignoringOtherApps: true)
                    store.record(.shellDidActivate)
                }
            )
        }
        .onAppear { store.refresh() }
    }

    private func openComposer() {
        openWindow(id: mainWindowID)
        NSApp.activate(ignoringOtherApps: true)
        store.record(.shellDidActivate)
    }
}

/// The standard menu set plus a Research menu (R2).
///
/// Every item here **records an intent** or moves the person to the surface that
/// can compose one; none of them executes research. That is what keeps the menu
/// bar unable to damage a run — the same rule as the popover's buttons, applied
/// where it is easiest to forget.
private struct ResearchCommands: Commands {
    @ObservedObject var store: ShellStore
    @Binding var selection: ShellSection

    var body: some Commands {
        // Replaces the default "New Item" so ⌘N means the app's actual new thing.
        CommandGroup(replacing: .newItem) {
            Button("New Research") { selection = .research }
                .keyboardShortcut("n", modifiers: .command)
        }

        CommandMenu("Research") {
            Button("New Research") { selection = .research }
                .keyboardShortcut("n", modifiers: .command)

            // No run id, because a menu item has no run in hand. The host stops
            // the only live run when there is exactly one, and stops nothing when
            // there are several — guessing is how somebody loses the wrong hour.
            Button("Stop Run") { store.record(.stopRun) }
                .keyboardShortcut(".", modifiers: .command)

            Divider()

            Button("Refresh Status") { store.refresh() }
                .keyboardShortcut("r", modifiers: .command)
        }

        // The seven sections, reachable from the keyboard as well as the sidebar (R10).
        CommandGroup(after: .sidebar) {
            Divider()
            ForEach(Array(SectionCatalog.all.enumerated()), id: \.element) { index, section in
                Button(section.title) { selection = section }
                    .keyboardShortcut(
                        KeyEquivalent(Character("\(index + 1)")),
                        modifiers: .command
                    )
            }
        }
    }
}
