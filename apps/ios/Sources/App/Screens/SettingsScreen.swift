import SwiftUI
import DossierKit

/// Settings, most of which are the Mac's and are read here rather than set.
///
/// `DOS-cloud-sync` puts the keys, the budgets, the config and the device names
/// in one sealed envelope and the phone reads the plaintext half. It does not
/// offer to change them: the Mac is the keyholder, and a phone that edited a
/// budget it cannot enforce would be showing a control that does nothing.
struct SettingsScreen: View {
    @Environment(\.theme) private var theme
    @ObservedObject var store: AppStore

    @State private var confirmingUnpair = false

    var body: some View {
        Screen(.settings, eyebrow: "This phone", refresh: { await store.refreshSettings() }) {
            Lab("Cloud")
            HairlineRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Endpoint").font(theme.chromeSmall).foregroundStyle(theme.ink)
                    Text(store.api.baseURL.absoluteString)
                        .font(theme.monoLabel).foregroundStyle(theme.inkFaint).lineLimit(1)
                }
                Spacer(minLength: 0)
            }

            NavigationLink { PaywallScreen(store: store) } label: {
                HairlineRow {
                    Text("Subscription").font(theme.chromeSmall).foregroundStyle(theme.ink)
                    Spacer(minLength: 0)
                    Text(subscriptionSummary).font(theme.monoLabel).foregroundStyle(theme.inkFaint)
                }
            }
            .buttonStyle(.plain)

            Lab("Synced from your Macs").padding(.top, Spacing.xs)
            syncedSettings

            Lab("This device").padding(.top, Spacing.xs)
            Text("The pairing credential is held in this phone's Keychain and never leaves it. Unpairing removes it.")
                .font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
                .fixedSize(horizontal: false, vertical: true)

            ActionButton("Unpair this phone", style: .ghost) { confirmingUnpair = true }
        }
        .task { await store.refreshSettings() }
        .confirmationDialog(
            "Unpair this phone?",
            isPresented: $confirmingUnpair,
            titleVisibility: .visible
        ) {
            Button("Unpair", role: .destructive) { store.unpair() }
            Button("Keep it paired", role: .cancel) {}
        } message: {
            Text("Your Macs and your reports are unaffected. You can pair again with a new code.")
        }
    }

    private var subscriptionSummary: String {
        store.entitlement.value?.chip.text ?? "Not read yet"
    }

    @ViewBuilder
    private var syncedSettings: some View {
        switch store.settings {
        case .idle, .loading:
            LoadableState(isLoading: true, error: nil)
        case let .failed(error):
            LoadableState(isLoading: false, error: error)
        case let .loaded(envelope), let .offline(.some(envelope)):
            if envelope.fields.isEmpty && envelope.keys.isEmpty {
                EmptyBlock(
                    label: "Sync is off",
                    body: "Turn on cloud sync on a Mac and its settings appear here. Off means nothing leaves that machine."
                )
            } else {
                ForEach(envelope.fields.keys.sorted(), id: \.self) { field in
                    if let value = envelope.fields[field] {
                        HairlineRow {
                            Text(field).font(theme.chromeSmall).foregroundStyle(theme.ink)
                            Spacer(minLength: Spacing.xs)
                            Text(value.value)
                                .font(theme.monoLabel).foregroundStyle(theme.inkFaint).lineLimit(1)
                        }
                    }
                }
                ForEach(envelope.keys.keys.sorted(), id: \.self) { provider in
                    HairlineRow {
                        Text(provider).font(theme.chromeSmall).foregroundStyle(theme.ink)
                        Spacer(minLength: Spacing.xs)
                        // Sealed means sealed. The passphrase is not on this
                        // device, so the phone states where the key is rather
                        // than pretending it could show one.
                        Chip("Sealed in your account", tone: .ok)
                    }
                }
            }
        case .offline(nil):
            LoadableState(isLoading: false, error: .offline)
        }
    }
}
