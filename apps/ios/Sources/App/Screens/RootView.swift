import SwiftUI
import DossierKit

/// The four tabs, in the mock's order.
///
/// **A native `TabView`, not the mock's drawn one.** DESIGN.md §10's shared rule
/// is that chrome the OS owns uses the OS's material and font, and a tab bar is
/// the clearest case of that: it gets the system's 44pt targets, its
/// VoiceOver behaviour and its iPad adaptation for nothing. The mock is
/// authoritative on *which* tabs exist and what each opens — that is what is
/// taken from it — and DESIGN.md is authoritative on the material.
enum Tab: String, CaseIterable, Identifiable {
    case fleet, reports, spend, settings

    var id: String { rawValue }

    var title: String {
        switch self {
        case .fleet: return "Fleet"
        case .reports: return "Reports"
        case .spend: return "Spend"
        case .settings: return "Settings"
        }
    }

    var symbol: String {
        switch self {
        case .fleet: return "rectangle.on.rectangle"
        case .reports: return "doc.text"
        case .spend: return "list.bullet"
        case .settings: return "gearshape"
        }
    }
}

/// The phone's shell.
struct RootView: View {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @ObservedObject var store: AppStore
    @ObservedObject var router: DeepLinkRouter

    var body: some View {
        ThemedRoot {
            Group {
                if !store.isPaired {
                    // Not an error screen. A phone with no credential has not
                    // failed at anything; it has not been paired, and pairing is
                    // free and takes a code read aloud across a room.
                    PairingScreen(store: store)
                } else if sizeClass == .regular {
                    // DESIGN.md §10 iPadOS: the Mac's structure with the phone's
                    // material. Not a stretched phone — that is the failure the
                    // section exists to prevent.
                    PadRootView(store: store, router: router)
                } else {
                    phone
                }
            }
        }
        .task { await store.refreshAll() }
    }

    private var phone: some View {
        TabView(selection: $router.tab) {
            ForEach(Tab.allCases) { tab in
                NavigationStack { screen(for: tab) }
                    .tabItem { Label(tab.title, systemImage: tab.symbol) }
                    .tag(tab)
            }
        }
        // The persistent slim status row, above the tab bar and therefore on
        // EVERY tab — "a user who opened the app during a run wants that first".
        .safeAreaInset(edge: .bottom) {
            if let run = store.liveRun {
                LiveStatusRow(run: run, now: store.serverNow) { router.open(DeepLink.run(id: run.id).url) }
            }
        }
        // A sheet rather than a `navigationDestination`: the destination
        // modifier has to sit INSIDE a `NavigationStack` to do anything, and
        // there are four of them here — one per tab. A run opened from the
        // persistent status row is not "deeper into the current tab" anyway; it
        // is the thing the whole app is currently about.
        .sheet(isPresented: router.isShowingRun) {
            if let run = router.selectedRun(in: store) {
                NavigationStack { RunScreen(store: store, run: run) }
            }
        }
    }

    @ViewBuilder
    private func screen(for tab: Tab) -> some View {
        switch tab {
        case .fleet: FleetScreen(store: store, router: router)
        case .reports: ReportsScreen(store: store)
        case .spend: SpendScreen(store: store)
        case .settings: SettingsScreen(store: store)
        }
    }
}

/// The mock's `.live` row: a pulsing dot, the run's title truncated, and a mono
/// elapsed clock. **No percentage** — a 4–60 minute job cannot honestly compute
/// one, and there is nowhere in this type to put one.
struct LiveStatusRow: View {
    @Environment(\.theme) private var theme

    let run: WireRun
    let now: Date
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: Spacing.xs) {
                PulsingDot(.live)
                Text(run.title)
                    .font(theme.chromeSmall)
                    .foregroundStyle(theme.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: Spacing.xs)
                Text(Elapsed.format(now.timeIntervalSince(run.startedAtDate)))
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .monospacedDigit()
            }
            .padding(.horizontal, Spacing.md)
            .frame(minHeight: Layout.minimumTarget)
            .frame(maxWidth: .infinity)
            .background(theme.paperShade)
            .overlay(alignment: .top) { Rectangle().fill(theme.rule).frame(height: 1) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(run.title), running, \(Elapsed.format(now.timeIntervalSince(run.startedAtDate), .words)) elapsed")
    }
}

/// The mock's screen scaffold: the `.nav` block, then a scrolling body.
///
/// The header sits inside the safe area, which on the reference frame puts its
/// first pixel below the Dynamic Island. Nothing here reaches above that line.
struct Screen<Content: View>: View {
    @Environment(\.theme) private var theme

    private let screen: IOSScreen
    private let eyebrow: String
    private let refresh: (() async -> Void)?
    private let content: () -> Content

    init(_ screen: IOSScreen, eyebrow: String,
         refresh: (() async -> Void)? = nil,
         @ViewBuilder content: @escaping () -> Content) {
        self.screen = screen
        self.eyebrow = eyebrow
        self.refresh = refresh
        self.content = content
    }

    var body: some View {
        VStack(spacing: 0) {
            NavHeader(eyebrow: eyebrow, title: screen.title)
            Rectangle().fill(theme.rule).frame(height: 1)
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.sm) { content() }
                    .padding(.horizontal, Spacing.md)
                    .padding(.vertical, Spacing.sm)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .refreshable { await refresh?() }
        }
        .background(theme.paper)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .navigationBar)
    }
}

/// What a surface shows while it has no answer yet, and when the answer is that
/// the network is gone.
///
/// It is a view rather than a habit so no screen can forget one of the states:
/// a `Loadable` handed to this renders all five.
struct LoadableState: View {
    @Environment(\.theme) private var theme

    let isLoading: Bool
    let error: APIError?

    var body: some View {
        if isLoading {
            HStack(spacing: Spacing.xs) {
                PulsingDot(.none, size: 6)
                Text("Reading…").font(theme.mono).foregroundStyle(theme.inkFaint)
            }
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.vertical, Spacing.lg)
        } else if let error {
            Notice(
                chip: error == .offline ? "Offline" : "Cannot read",
                title: error == .offline ? "No connection" : "Something went wrong",
                detail: error.message,
                tone: error == .offline ? .warning : .error
            )
        }
    }
}
