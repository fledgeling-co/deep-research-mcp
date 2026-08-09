import SwiftUI
import DossierKit

/// Which Macs can take work, by name.
///
/// **An asleep machine is dimmed, never hidden.** A fleet that silently drops a
/// machine is how a user concludes the product is broken, so there is no filter
/// here and `DeviceRow` has no hidden state to enter.
struct FleetScreen: View {
    @Environment(\.theme) private var theme
    @ObservedObject var store: AppStore
    @ObservedObject var router: DeepLinkRouter

    @State private var composing = false

    var body: some View {
        Screen(.fleet, eyebrow: "Dispatch to", refresh: { await store.refreshAll() }) {
            if store.isOffline { offlineBlock }

            switch store.fleet {
            case .idle, .loading:
                LoadableState(isLoading: true, error: nil)
            case let .failed(error):
                LoadableState(isLoading: false, error: error)
            case let .loaded(fleet), let .offline(.some(fleet)):
                devices(fleet)
            case .offline(nil):
                LoadableState(isLoading: false, error: .offline)
            }
        }
        .sheet(isPresented: $composing) {
            NavigationStack { NewResearchScreen(store: store) }
        }
    }

    @ViewBuilder
    private func devices(_ fleet: Fleet) -> some View {
        ForEach(fleet.devices) { device in
            DeviceRow(device: device, now: fleet.now)
        }

        // Cloud is a row like any other, and it says why it is unavailable
        // rather than vanishing when it is.
        HairlineRow {
            PulsingDot(fleet.cloud.available ? .ok : .none)
            VStack(alignment: .leading, spacing: 1) {
                Text("Cloud").font(theme.chromeEmphasis).foregroundStyle(theme.ink)
                Text(fleet.cloud.available
                     ? "subscription · always on"
                     : (fleet.cloud.unavailableReason ?? "unavailable"))
                    .font(theme.monoLabel)
                    .foregroundStyle(theme.inkFaint)
            }
            Spacer(minLength: Spacing.xs)
            Chip(fleet.cloud.available ? "Default" : "Locked",
                 tone: fleet.cloud.available ? .info : nil)
        }
        .opacity(fleet.cloud.available ? 1 : 0.5)

        if fleet.devices.isEmpty {
            EmptyBlock(
                label: "No Macs paired",
                body: "Pair a Mac and it appears here with its name, its keys and whether it is awake.",
                actionTitle: nil
            )
        } else {
            // This viewport's single filled proof-red moment. `IOSScreen.fleet`
            // declares exactly one, and `DesignRuleTests` counts it.
            ActionButton("Start research", style: .proof) { composing = true }
                .padding(.top, Spacing.xs)
        }
    }

    private var offlineBlock: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            Notice(
                chip: "Offline",
                title: "Paused, not failed",
                detail: "It resumes on its own when you're back. Nothing is lost and nothing is re-charged."
            )
            Lab("Available offline")
            HairlineRow {
                Text("\(store.reports.count) saved reports")
                    .font(theme.chromeSmall).foregroundStyle(theme.ink)
                Spacer(minLength: Spacing.xs)
                Chip("Readable", tone: .ok)
            }
            HairlineRow {
                Text("Spend history").font(theme.chromeSmall).foregroundStyle(theme.ink)
                Spacer(minLength: Spacing.xs)
                Chip(store.ledger.hasAnswer ? "Readable" : "Not read yet",
                     tone: store.ledger.hasAnswer ? .ok : nil)
            }
            HairlineRow {
                Text("Start a new run").font(theme.chromeSmall).foregroundStyle(theme.ink)
                Spacer(minLength: Spacing.xs)
                Chip("Needs a connection")
            }
            .opacity(0.5)
        }
    }
}

/// One machine. Dimmed when unreachable; the detail line and the dot both come
/// from `DossierKit`, so the phone, the Mac and the web cannot describe the same
/// machine three ways.
struct DeviceRow: View {
    @Environment(\.theme) private var theme

    let device: Device
    let now: Date

    private var dot: DotState {
        switch device.dotState(at: now) {
        case .live: return .live
        case .ok: return .ok
        case .off: return .none
        }
    }

    private var isAsleep: Bool { device.dotState(at: now) == .off }

    var body: some View {
        HairlineRow {
            PulsingDot(dot)
            VStack(alignment: .leading, spacing: 1) {
                Text(device.name).font(theme.chromeEmphasis).foregroundStyle(theme.ink)
                Text(device.detail(at: now, density: .compact))
                    .font(theme.monoLabel)
                    .foregroundStyle(theme.inkFaint)
                    .lineLimit(1)
            }
            Spacer(minLength: Spacing.xs)
            Chip(isAsleep ? "Asleep" : "Ready", tone: isAsleep ? nil : .ok)
        }
        // Dimmed, never hidden.
        .opacity(isAsleep ? 0.5 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(device.name), \(isAsleep ? "asleep" : "ready"), \(device.detail(at: now, density: .compact))")
    }
}
