import SwiftUI
import AppCore

/// The Settings row `DOS-macos-shell` left a placeholder for, and the sheet that
/// must precede it.
///
/// The sheet is the whole of acceptance A2 — "turning sync on states plainly
/// what will be uploaded, before it uploads" — and it is **generated from
/// `SyncScope.all`**, which is the same list `SyncEngine` iterates to build the
/// envelope and which `SyncScopeTests` pins to the TypeScript contract. A field
/// that is uploaded and not shown here is not a review miss; it is a failing
/// test in two languages.
///
/// Accent budget: the sheet's confirm is its viewport's one proof-red fill. The
/// row's own `Turn on…` is ink-filled, and the stalled state is a wash with an
/// icon and a label rather than a red fill — a failed sync is a statement, not a
/// call to action.
public struct CloudSyncRow: View {
    @Environment(\.theme) private var theme

    @State private var showingSheet = false
    @State private var showingTurnOff = false
    @State private var state: SyncState

    private let settings: CloudSyncSettings
    private let itemCount: Int
    private let onEnable: (String) -> Void
    private let onDisable: (Bool) -> Void

    public init(
        settings: CloudSyncSettings,
        itemCount: Int = SyncScope.all.count,
        onEnable: @escaping (String) -> Void = { _ in },
        onDisable: @escaping (Bool) -> Void = { _ in }
    ) {
        self.settings = settings
        self.itemCount = itemCount
        self.onEnable = onEnable
        self.onDisable = onDisable
        _state = State(initialValue: settings.state)
    }

    public var body: some View {
        HStack(alignment: .top, spacing: Spacing.sm) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Cloud sync")
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                Text(
                    "Keys, budgets and device names sync to your account and appear on iPhone, iPad and your other Macs. Off means nothing leaves this machine."
                )
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)

                if state == .stalled {
                    ShellNotice("✕ " + settings.detail(itemCount: itemCount), wash: .error)
                        .padding(.top, 3)
                } else {
                    Text(settings.detail(itemCount: itemCount))
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                        .padding(.top, 3)
                }
            }

            Spacer(minLength: Spacing.md)

            Chip(state.title, tone: chipTone)

            switch state {
            case .off:
                // Opens the sheet. It does NOT turn sync on — nothing is
                // uploaded until the sheet is confirmed, and a toggle that
                // flipped here would have made the disclosure advisory.
                ShellButton("Turn on…", style: .primary) { showingSheet = true }
                    .fixedSize()
            case .on:
                ShellButton("Turn off", style: .ghost) { showingTurnOff = true }
                    .fixedSize()
            case .stalled:
                ShellButton("Retry", style: .ghost) { state = settings.state }
                    .fixedSize()
            }
        }
        .padding(.vertical, 11)
        .sheet(isPresented: $showingSheet) {
            CloudSyncDisclosureSheet(
                keyCount: itemCount,
                onConfirm: { passphrase in
                    settings.isEnabled = true
                    state = settings.state
                    showingSheet = false
                    onEnable(passphrase)
                },
                onCancel: { showingSheet = false }
            )
        }
        .sheet(isPresented: $showingTurnOff) {
            CloudSyncTurnOffSheet(
                onStop: { alsoRemove in
                    settings.isEnabled = false
                    state = settings.state
                    showingTurnOff = false
                    onDisable(alsoRemove)
                },
                onCancel: { showingTurnOff = false }
            )
        }
    }

    private var chipTone: Chip.Tone {
        switch state {
        case .off: return .neutral
        case .on: return .ok
        case .stalled: return .error
        }
    }
}

/// The sheet. Itemised, not summarised.
///
/// A summary satisfies "states what will be uploaded" on the day it is written
/// and stops being true the first time a field is added. This list comes from
/// the array the uploader walks, so the two cannot diverge.
public struct CloudSyncDisclosureSheet: View {
    @Environment(\.theme) private var theme
    @State private var passphrase = ""

    private let keyCount: Int
    private let onConfirm: (String) -> Void
    private let onCancel: () -> Void

    public init(keyCount: Int, onConfirm: @escaping (String) -> Void, onCancel: @escaping () -> Void) {
        self.keyCount = keyCount
        self.onConfirm = onConfirm
        self.onCancel = onCancel
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Lab("What will be uploaded")
                    .padding(.bottom, Spacing.sm)

                ForEach(SyncScope.all) { entry in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(entry.label)
                            .font(theme.chromeEmphasis)
                            .foregroundStyle(theme.ink)
                        Text(entry.detail)
                            .font(theme.chrome)
                            .foregroundStyle(theme.inkMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 9)
                    HairlineDivider()
                }

                Lab("What will not")
                    .padding(.top, Spacing.md)
                    .padding(.bottom, Spacing.xs)
                ForEach(SyncScope.exclusions, id: \.self) { line in
                    Text(line)
                        .font(theme.chrome)
                        .foregroundStyle(theme.inkMuted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, 4)
                }

                Lab("Sync passphrase")
                    .padding(.top, Spacing.md)
                    .padding(.bottom, Spacing.xs)
                // A system control: OS chrome takes the OS's own material
                // (DESIGN.md §10). `SecureField` also keeps the value out of
                // every screenshot and screen recording, which a `TextField`
                // with a dot mask would not.
                SecureField("", text: $passphrase)
                    .textFieldStyle(.roundedBorder)
                    .font(theme.mono)
                    .accessibilityLabel("Sync passphrase")

                ShellNotice("⚠ " + SyncScope.passphraseWarning, wash: .warning)
                    .padding(.top, Spacing.xs)

                Text(SyncScope.conflictRule)
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.sm)

                HStack(spacing: Spacing.xs) {
                    ShellButton("Turn on sync", style: .proof) { onConfirm(passphrase) }
                        .fixedSize()
                        .disabled(passphrase.isEmpty)
                    ShellButton("Not now", style: .text, action: onCancel)
                        .fixedSize()
                }
                .padding(.top, Spacing.md)

                Text("Nothing is uploaded until you press that button.")
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .padding(.top, Spacing.sm)
            }
            .padding(Spacing.lg)
            .frame(maxWidth: 560, alignment: .leading)
        }
        .background(theme.paper)
    }
}

/// Turning it off, and the question that has two honest answers.
///
/// "Off" alone is ambiguous about what was already uploaded, and an ambiguous
/// off is worse than either behaviour — so both are offered and the copy says
/// what each does.
public struct CloudSyncTurnOffSheet: View {
    @Environment(\.theme) private var theme

    private let onStop: (Bool) -> Void
    private let onCancel: () -> Void

    public init(onStop: @escaping (Bool) -> Void, onCancel: @escaping () -> Void) {
        self.onStop = onStop
        self.onCancel = onCancel
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            Text("Stop syncing this Mac?")
                .font(theme.chromeEmphasis)
                .foregroundStyle(theme.ink)
            Text("This Mac stops sending and stops receiving. Your keys stay in this Mac’s Keychain and go on working here.")
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)
                .fixedSize(horizontal: false, vertical: true)
            Text("What is already in your account stays there, and your other devices keep using it. Remove it from the account to delete it.")
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: Spacing.xs) {
                ShellButton("Stop syncing", style: .ghost) { onStop(false) }.fixedSize()
                ShellButton("Stop and remove from my account", style: .ghost) { onStop(true) }.fixedSize()
                ShellButton("Cancel", style: .text, action: onCancel).fixedSize()
            }
            .padding(.top, Spacing.xs)
        }
        .padding(Spacing.lg)
        .frame(maxWidth: 560, alignment: .leading)
        .background(theme.paper)
    }
}
