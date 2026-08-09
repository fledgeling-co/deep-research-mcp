import SwiftUI
import AppCore

/// The window — a real `NavigationSplitView` with the mock's seven sections (R1, R10).
///
/// The sidebar is the one place vibrancy is used, and it drops to a flat
/// `--paper-shade` under Reduce Transparency or Increase Contrast (R6). Content is
/// paper, always (DESIGN.md §10).
public struct RootWindow: View {
    @Environment(\.theme) private var theme
    @Binding private var selection: ShellSection

    private let settings: ShellSettings
    /// Required rather than defaulted. A default would have to invent a store,
    /// and a Settings screen wired to an in-memory one would show the toggle
    /// resetting to off on every launch — which looks exactly like the bug this
    /// feature exists to prevent.
    private let sync: CloudSyncSettings
    private let keysBudgets: KeysBudgetsModel
    private let reports: ReportsSurface
    private let onIntent: (Intent.Kind) -> Void

    public init(
        selection: Binding<ShellSection>,
        settings: ShellSettings,
        sync: CloudSyncSettings,
        keysBudgets: KeysBudgetsModel = KeysBudgetsModel(rows: []),
        reports: ReportsSurface = .unloaded,
        onIntent: @escaping (Intent.Kind) -> Void
    ) {
        _selection = selection
        self.settings = settings
        self.sync = sync
        self.keysBudgets = keysBudgets
        self.reports = reports
        self.onIntent = onIntent
    }

    public var body: some View {
        NavigationSplitView {
            sidebar
        } detail: {
            detail
        }
        .frame(
            minWidth: WindowMetrics.windowMinWidth,
            minHeight: WindowMetrics.windowMinHeight
        )
    }

    private var sidebar: some View {
        List(SectionCatalog.all, selection: Binding(
            get: { Optional(selection) },
            set: { if let new = $0 { selection = new } }
        )) { section in
            // Sidebar rows are chrome the OS owns, so they take the system font and
            // the system's own selection material (DESIGN.md §10's shared rule).
            Label(section.title, systemImage: section.symbol)
                .tag(section)
        }
        .navigationSplitViewColumnWidth(
            min: WindowMetrics.sidebarMinWidth,
            ideal: WindowMetrics.sidebarIdealWidth,
            max: 320
        )
        // Vibrancy on the sidebar only, and only when the user has not asked for
        // less of it.
        .scrollContentBackground(theme.sidebarIsVibrant ? .visible : .hidden)
        .background(theme.sidebarIsVibrant ? AnyShapeStyle(.regularMaterial) : AnyShapeStyle(theme.paperShade))
    }

    private var detail: some View {
        SectionDetail(
            section: selection,
            settings: settings,
            sync: sync,
            keysBudgets: keysBudgets,
            reports: reports,
            onIntent: onIntent
        )
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(theme.paper)
            .navigationTitle("Dossier")
            .navigationSubtitle(selection.windowSubtitle)
    }
}

/// One section's content. Six of the seven render the mock's own empty/first-run
/// state, because a sibling feature owns the content; Settings is real.
public struct SectionDetail: View {
    @Environment(\.theme) private var theme

    private let section: ShellSection
    private let settings: ShellSettings
    private let sync: CloudSyncSettings
    private let onIntent: (Intent.Kind) -> Void
    private let keysBudgets: KeysBudgetsModel
    private let ledger: LedgerModel
    private let credits: CreditsModel
    private let reports: ReportsSurface

    public init(
        section: ShellSection,
        settings: ShellSettings,
        sync: CloudSyncSettings,
        keysBudgets: KeysBudgetsModel = KeysBudgetsModel(rows: []),
        ledger: LedgerModel = .unloaded,
        credits: CreditsModel = .unloaded,
        reports: ReportsSurface = .unloaded,
        onIntent: @escaping (Intent.Kind) -> Void
    ) {
        self.section = section
        self.settings = settings
        self.sync = sync
        self.keysBudgets = keysBudgets
        self.ledger = ledger
        self.credits = credits
        self.reports = reports
        self.onIntent = onIntent
    }

    public var body: some View {
        // An explicit `@ViewBuilder` property rather than a `Group`. With four
        // branches the compiler stopped inferring `Group`'s content type and
        // resolved it against `TableColumn` instead, which fails with an error
        // naming generic parameters that appear nowhere in this file.
        content
    }

    @ViewBuilder
    private var content: some View {
        if section == .settings {
            SettingsView(settings: settings, sync: sync)
        } else if section == .reports {
            // Unconditional, unlike the three sections below, and the difference
            // is the point. Those fall through to the shell's empty state until
            // their data has been read; this section OWNS its unloaded state and
            // draws the mock's skeleton for it. Falling through here would show
            // "No reports yet" before the library had been opened, which is the
            // claim `ReportsModel.State` exists to keep the shell from making.
            ReportsSection(surface: reports) { onIntent(.startResearch) }
        } else if section == .keys && !keysBudgets.isEmpty {
            // The shell's empty state stands until this Mac actually holds a
            // key or a ceiling; after that the real board replaces it.
            KeysBudgetsView(
                model: keysBudgets,
                onSetKey: { _ in onIntent(.providerKeyChanged) },
                onEditBudget: { _ in onIntent(.setBudget) }
            )
        } else if section == .ledger && ledger.hasLoaded {
            // The shell's empty state stands until the ledger has actually been
            // read. `unloaded` is not `empty`: telling a user they have no
            // transactions when the truth is that nothing has been fetched says
            // their spending history is gone.
            LedgerView(model: ledger) { _ in onIntent(.loadOlderTransactions) }
        } else if section == .credits && credits.hasLoaded {
            // The shell's empty state stands until the account's entitlement has
            // actually been read. `unloaded` is not `notSubscribed`: telling
            // somebody their plan does not include credits, when the truth is
            // that we have not asked yet, is a claim we have no basis for.
            CreditsView(
                model: credits,
                onTopUp: { _ in onIntent(.startTopUp) },
                onSeePlans: { onIntent(.seePlans) }
            )
        } else if let copy = section.emptyState {
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.md) {
                    EmptyBlock(copy) { onIntent(.startResearch) }
                    if let owner = section.ownedBy {
                        // The honest line. An empty section here is a scope
                        // boundary, not an unfinished screen, and saying which
                        // feature fills it in costs one mono line.
                        Text("This section is the shell. \(owner) fills it in.")
                            .font(theme.mono)
                            .foregroundStyle(theme.inkFaint)
                    }
                }
                .padding(Spacing.lg)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}
