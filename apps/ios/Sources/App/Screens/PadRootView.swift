import SwiftUI
import DossierKit

/// The iPad: the Mac's **structure** with the phone's **material**.
///
/// A persistent source list, a content pane, a trailing inspector. Landscape is
/// primary — three columns do not fit 834pt of portrait width — and in portrait
/// the source list collapses to an overlay and the inspector drops entirely
/// while the content keeps its measure.
///
/// **Not a stretched phone.** A two-column phone layout blown up to 834pt is the
/// failure DESIGN.md §10 iPadOS exists to prevent, and the reason this file is
/// not a `TabView` with bigger padding.
struct PadRootView: View {
    @Environment(\.theme) private var theme
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @ObservedObject var store: AppStore
    @ObservedObject var router: DeepLinkRouter

    @State private var visibility: NavigationSplitViewVisibility = .all

    var body: some View {
        NavigationSplitView(columnVisibility: $visibility) {
            sourceList
                .navigationSplitViewColumnWidth(Layout.padSourceListWidth)
        } detail: {
            HStack(spacing: 0) {
                content
                    .frame(maxWidth: .infinity)
                if let inspector = layout.inspector {
                    Rectangle().fill(theme.rule).frame(width: 1)
                    PadInspectorPane(kind: inspector, store: store, router: router)
                        .frame(width: Layout.padInspectorWidth)
                }
            }
        }
        .navigationSplitViewStyle(.balanced)
        .safeAreaInset(edge: .bottom) {
            if let run = store.liveRun {
                LiveStatusRow(run: run, now: store.serverNow) { router.runId = run.id }
            }
        }
    }

    /// What is showing, and therefore what — if anything — there is to inspect.
    private var layout: PadLayout {
        PadLayout(
            screen: router.runId != nil ? .run : screen(for: router.tab),
            isPortrait: verticalSizeClass == .regular
        )
    }

    private func screen(for tab: Tab) -> IOSScreen {
        switch tab {
        case .fleet: return .fleet
        case .reports: return .reports
        case .spend: return .spend
        case .settings: return .settings
        }
    }

    /// A sidebar's selection is optional — a person can deselect a row — while
    /// the app always has a surface showing. Clearing the sidebar leaves the
    /// content where it was rather than emptying the pane, which is the same
    /// reason the inspector is absent rather than empty on a list surface.
    private var selection: Binding<Tab?> {
        Binding(get: { router.tab }, set: { if let new = $0 { router.tab = new } })
    }

    private var sourceList: some View {
        List(selection: selection) {
            Section("Library") {
                ForEach([Tab.reports, .spend]) { tab in
                    Label(tab.title, systemImage: tab.symbol).tag(tab)
                        .frame(minHeight: Layout.minimumTarget)
                }
            }
            Section("Devices") {
                Label(Tab.fleet.title, systemImage: Tab.fleet.symbol).tag(Tab.fleet)
                    .frame(minHeight: Layout.minimumTarget)
                // Dimmed, never hidden — the same rule the phone's rows carry.
                ForEach(store.fleet.value?.devices ?? []) { device in
                    Label(device.name, systemImage: "desktopcomputer")
                        .opacity(device.dotState(at: store.serverNow) == .off ? 0.5 : 1)
                        .frame(minHeight: Layout.minimumTarget)
                }
            }
            Section("Recent") {
                ForEach(store.reports.prefix(5)) { run in
                    Text(run.title).lineLimit(1).frame(minHeight: Layout.minimumTarget)
                }
            }
            Section {
                Label(Tab.settings.title, systemImage: Tab.settings.symbol).tag(Tab.settings)
                    .frame(minHeight: Layout.minimumTarget)
            }
        }
        .listStyle(.sidebar)
        .navigationTitle("Dossier")
    }

    @ViewBuilder
    private var content: some View {
        if let run = router.selectedRun(in: store) {
            RunScreen(store: store, run: run)
        } else {
            switch router.tab {
            case .fleet: FleetScreen(store: store, router: router)
            case .reports: ReportsScreen(store: store)
            case .spend: SpendScreen(store: store)
            case .settings: SettingsScreen(store: store)
            }
        }
    }
}

/// The split decision, taken as a value so it can be asserted without rendering.
///
/// The rule it enforces: **a list surface has no inspector at all**, and in
/// portrait nothing does. There is no `.empty` inspector case to fall into,
/// which is what stops the empty shell DESIGN.md §10 names.
struct PadLayout: Equatable {
    let screen: IOSScreen
    let isPortrait: Bool

    var inspector: PadInspector? {
        // Portrait is 834pt wide and the content pane keeps its measure; an
        // inspector there would take the measure, not the slack.
        isPortrait ? nil : screen.inspector
    }

    /// In portrait the source list is an overlay behind a button rather than a
    /// column that is always there.
    var sourceListIsOverlay: Bool { isPortrait }

    /// The reading column does not stretch to fill the space just because the
    /// space exists.
    var readingWidth: Double { Layout.readingColumnWidth }
}

/// The trailing column: sources for a report, run metadata for a run.
struct PadInspectorPane: View {
    @Environment(\.theme) private var theme

    let kind: PadInspector
    @ObservedObject var store: AppStore
    @ObservedObject var router: DeepLinkRouter

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.sm) {
                switch kind {
                case .sources:
                    Lab("Sources")
                    Text(ReportExport.corroborationNote)
                        .font(theme.monoLabel).foregroundStyle(theme.inkFaint)
                        .fixedSize(horizontal: false, vertical: true)
                case .runDetail:
                    runDetail
                }
            }
            .padding(Spacing.md)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(theme.paperShade)
    }

    @ViewBuilder
    private var runDetail: some View {
        if let run = router.selectedRun(in: store) {
            Lab("This run")
            detailRow("On", run.targetName)
            detailRow("Depth", run.tier.rawValue)
            // A band, always. There is no path here that produces one figure.
            detailRow("Estimate", run.estimate.formatted)
            if let budget = store.budgets.value?.first(where: { $0.budget != nil }) {
                Lab(budget.providerLabel).padding(.top, Spacing.sm)
                Text(budget.pair).font(theme.mono).foregroundStyle(theme.ink)
                BudgetMeter(position: budget.position, palette: theme.palette)
                    .frame(height: 5)
            }
            ActionButton("Stop this run", style: .ghost) {
                Task { await store.stopRun(id: run.id) }
            }
            .padding(.top, Spacing.sm)
        }
    }

    private func detailRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
            Spacer()
            Text(value).font(theme.monoLabel).foregroundStyle(theme.ink)
        }
        .frame(minHeight: 28)
    }
}
