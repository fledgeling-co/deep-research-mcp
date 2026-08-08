import SwiftUI
import AppCore
import DossierRunners

/// The Settings rows this shell owns, plus the skill-install row `DOS-runners`
/// adds.
///
/// The mock's Settings screen carries five. Cloud sync belongs to
/// `DOS-cloud-sync`; drawing it here would duplicate a sibling and collide with it
/// at merge, so it does not appear. The rows that *are* here are the mock's own, in
/// the mock's order.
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
    private let installer: SkillInstaller

    public init(settings: ShellSettings, installer: SkillInstaller = SkillInstaller()) {
        self.settings = settings
        self.installer = installer
        _keepRunning = State(initialValue: settings.keepRunningWhenWindowClosed)
        _appearance = State(initialValue: settings.appearance)
        _endpoint = State(initialValue: settings.endpointURL)
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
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

                HairlineDivider()

                Text("Cloud sync lands here with DOS-cloud-sync.")
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .padding(.top, Spacing.md)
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
