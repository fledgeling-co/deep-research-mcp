import SwiftUI
import AppCore

/// The three Settings rows this feature owns.
///
/// The mock's Settings screen carries five. Cloud sync belongs to `DOS-cloud-sync`
/// and skill install to `DOS-runners`; drawing either here would duplicate a sibling
/// and collide with it at merge, so neither appears. The rows that *are* here are
/// the mock's own, in the mock's order.
public struct SettingsView: View {
    @Environment(\.theme) private var theme

    @State private var keepRunning: Bool
    @State private var appearance: AppearancePreference
    @State private var endpoint: String

    private let settings: ShellSettings

    public init(settings: ShellSettings) {
        self.settings = settings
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

                Text("Cloud sync and skill install land here with DOS-cloud-sync and DOS-runners.")
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .padding(.top, Spacing.md)
            }
            .padding(Spacing.lg)
            .frame(maxWidth: 720, alignment: .leading)
        }
    }

    /// The mock's `.row` — 11pt vertical rhythm, hairline separated.
    private func row<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        HStack(alignment: .top, spacing: Spacing.sm) {
            content()
        }
        .padding(.vertical, 11)
    }
}
