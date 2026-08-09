import SwiftUI
import AppCore
import DossierKit
import DossierRunners

/// The Settings rows, in the mock's own order.
///
/// Cloud sync leads, as it does in the mock, and it is drawn by `CloudSyncRow`
/// rather than inline: the row owns two sheets and a tri-state, and the whole of
/// acceptance A2 lives in the disclosure it presents.
///
/// `DOS-macos-settings-wires` added the three rows beneath it that are call
/// sites for capabilities the Mac already had and could not reach: the account
/// this fleet belongs to, agent mode, and the key vault. Each is drawn by its
/// own type for `CloudSyncRow`'s reason — a row that owns a disclosure sheet is
/// not a row.
public struct SettingsView: View {
    @Environment(\.theme) private var theme

    @State private var keepRunning: Bool
    @State private var appearance: AppearancePreference
    @State private var endpoint: String
    /// Loaded in `.task`, not in `init`. `State(initialValue:)` evaluates its
    /// expression on EVERY view init even though only the first is kept, and
    /// reading this one digests the whole skill source off disk — so doing it there
    /// re-hashes 140K of files on every re-render.
    @State private var skillStatuses: [SkillTargetStatus] = []

    private let settings: ShellSettings
    private let sync: CloudSyncSettings
    private let installer: SkillInstaller
    private let account: FleetLinkState?
    private let vault: StatusSnapshot.VaultStatus
    /// Why this Mac cannot deposit a key, or nil when it can. Resolved by
    /// `VaultDisclosure.depositRefusal` from the device credential — the view
    /// carries the sentence, never the credential.
    private let vaultRefusal: String?
    private let agentMode: AgentModeRow.Status
    private let agentSourceLabel: String?
    private let agentDiagnostic: String?
    private let onIntent: (Intent.Kind, [String: String]) -> Void
    private let onAgentModeChange: (Bool) -> Void
    private let onCopyAgentConfig: () -> Void

    public init(
        settings: ShellSettings,
        sync: CloudSyncSettings,
        installer: SkillInstaller = SkillInstaller(),
        account: FleetLinkState? = nil,
        vault: StatusSnapshot.VaultStatus = .unreported,
        vaultRefusal: String? = nil,
        agentMode: AgentModeRow.Status = .off,
        agentSourceLabel: String? = nil,
        agentDiagnostic: String? = nil,
        onIntent: @escaping (Intent.Kind, [String: String]) -> Void = { _, _ in },
        onAgentModeChange: @escaping (Bool) -> Void = { _ in },
        onCopyAgentConfig: @escaping () -> Void = {}
    ) {
        self.settings = settings
        self.sync = sync
        self.installer = installer
        self.account = account
        self.vault = vault
        self.vaultRefusal = vaultRefusal
        self.agentMode = agentMode
        self.agentSourceLabel = agentSourceLabel
        self.agentDiagnostic = agentDiagnostic
        self.onIntent = onIntent
        self.onAgentModeChange = onAgentModeChange
        self.onCopyAgentConfig = onCopyAgentConfig
        _keepRunning = State(initialValue: settings.keepRunningWhenWindowClosed)
        _appearance = State(initialValue: settings.appearance)
        _endpoint = State(initialValue: settings.endpointURL)
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                CloudSyncRow(settings: sync)

                HairlineDivider()

                // Directly under cloud sync, and deliberately: the row above says
                // keys and budgets sync "to your account", which is a claim about
                // a fleet that may have none. This is where that gets settled.
                AccountRow(state: account) { onIntent(.attachFleet, [:]) }

                HairlineDivider()

                AgentModeRow(
                    enabled: settings.agentModeEnabled,
                    status: agentMode,
                    sourceLabel: agentSourceLabel,
                    diagnostic: agentDiagnostic,
                    onChange: { value in
                        settings.agentModeEnabled = value
                        onAgentModeChange(value)
                    },
                    onCopyConfig: onCopyAgentConfig
                )

                HairlineDivider()

                VaultRow(
                    status: vault,
                    refusal: vaultRefusal,
                    onDeposit: { provider in
                        onIntent(.depositKey, [
                            IntentPayload.provider: provider,
                            IntentPayload.acknowledgedDisclosure: String(VaultDisclosure.version),
                        ])
                    },
                    onRevoke: { provider in
                        onIntent(.revokeKey, [IntentPayload.provider: provider])
                    }
                )

                HairlineDivider()

                row {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Keep running when the window is closed")
                            .font(theme.chromeEmphasis)
                            .foregroundStyle(theme.ink)
                        Text("Stays in the menu bar and keeps accepting jobs from paired devices.")
                            .font(theme.chrome)
                            .foregroundStyle(theme.inkMuted)
                    }
                    Spacer(minLength: Spacing.md)
                    // A system control: OS chrome takes the OS's own material.
                    Toggle("", isOn: $keepRunning)
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .onChange(of: keepRunning) { _, value in settings.keepRunningWhenWindowClosed = value }
                        .accessibilityLabel("Keep running when the window is closed")
                }

                HairlineDivider()

                row {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Dossier endpoint")
                            .font(theme.chromeEmphasis)
                            .foregroundStyle(theme.ink)
                        Text("Point the apps at our cloud, your own deployment, or localhost.")
                            .font(theme.chrome)
                            .foregroundStyle(theme.inkMuted)
                        TextField("", text: $endpoint)
                            .textFieldStyle(.roundedBorder)
                            .font(theme.mono)
                            .frame(maxWidth: 420)
                            .onChange(of: endpoint) { _, value in settings.endpointURL = value }
                            .accessibilityLabel("Dossier endpoint")
                        if !settings.endpointIsWellFormed {
                            // States the fact; does not block typing and does not
                            // dial anything — nothing in this feature reaches the
                            // network.
                            Text("Not a complete http or https URL yet.")
                                .font(theme.mono)
                                .foregroundStyle(theme.ink(on: .warning))
                        }
                    }
                    Spacer(minLength: Spacing.md)
                }

                HairlineDivider()

                row {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Appearance")
                            .font(theme.chromeEmphasis)
                            .foregroundStyle(theme.ink)
                        Text("Follows the system by default.")
                            .font(theme.chrome)
                            .foregroundStyle(theme.inkMuted)
                    }
                    Spacer(minLength: Spacing.md)
                    Picker("", selection: $appearance) {
                        ForEach(AppearancePreference.allCases, id: \.self) { option in
                            Text(option.title).tag(option)
                        }
                    }
                    .labelsHidden()
                    .frame(width: 150)
                    .onChange(of: appearance) { _, value in settings.appearance = value }
                    .accessibilityLabel("Appearance")
                }

                HairlineDivider()

                SkillInstallRow(statuses: skillStatuses) {
                    // Records the outcome and re-reads. Nothing here spawns a runner
                    // or reaches the network; the worst an install can do is refuse.
                    installer.installAll()
                    skillStatuses = installer.statusOfAll()
                }

            }
            .padding(Spacing.lg)
            .frame(maxWidth: 720, alignment: .leading)
        }
        .task { skillStatuses = installer.statusOfAll() }
    }

    /// The mock's `.row` — 11pt vertical rhythm, hairline separated.
    private func row<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        HStack(alignment: .top, spacing: Spacing.sm) {
            content()
        }
        .padding(.vertical, 11)
    }
}
