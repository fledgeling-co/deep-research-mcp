import SwiftUI
import AppCore
import DossierKit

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
    /// What the host last published. The composer's runner picker and its fleet
    /// come from here, because the shell may not probe binaries itself.
    private let snapshot: StatusSnapshot
    /// What a press would be decided against, and what the budget sheet opens on.
    /// Both come from the host: the shell forms no opinion about money.
    private let standings: [ProviderStanding]
    private let budgetEditor: (ProviderDescriptorLite) -> BudgetEditorModel
    /// What the Fleet section's pairing panel draws.
    private let pairing: PairingPanelModel?
    /// The fleet this launch joined, for the unpair sheet's title. Nil after a
    /// relaunch, because `PairingState.lastFleetId` is memory-only by design.
    private let fleetId: String?
    /// Leaving the fleet. Not an intent: two Keychain deletes are synchronous and
    /// local, and routing them through the tick would leave the credential alive
    /// for up to five seconds after the button said otherwise
    /// (`spec-DOS-mac-unpair` D1).
    private let onUnpair: () -> Void
    /// Now carries a payload. `startResearch` was recorded with an empty one by
    /// every call site in the product, which is precisely why nothing could be
    /// started: an intent with no question is not a request.
    private let onIntent: (Intent.Kind, [String: String]) -> Void

    public init(
        selection: Binding<ShellSection>,
        settings: ShellSettings,
        sync: CloudSyncSettings,
        keysBudgets: KeysBudgetsModel = KeysBudgetsModel(rows: []),
        reports: ReportsSurface = .unloaded,
        snapshot: StatusSnapshot = .empty,
        standings: [ProviderStanding] = [],
        pairing: PairingPanelModel? = nil,
        fleetId: String? = nil,
        budgetEditor: @escaping (ProviderDescriptorLite) -> BudgetEditorModel
            = { BudgetEditorModel(descriptor: $0, limitCents: 0) },
        onUnpair: @escaping () -> Void = {},
        onIntent: @escaping (Intent.Kind, [String: String]) -> Void
    ) {
        _selection = selection
        self.settings = settings
        self.sync = sync
        self.keysBudgets = keysBudgets
        self.reports = reports
        self.snapshot = snapshot
        self.standings = standings
        self.pairing = pairing
        self.fleetId = fleetId
        self.budgetEditor = budgetEditor
        self.onUnpair = onUnpair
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
            snapshot: snapshot,
            standings: standings,
            pairing: pairing,
            fleetId: fleetId,
            budgetEditor: budgetEditor,
            onNavigate: { selection = $0 },
            onUnpair: onUnpair,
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
    private let onIntent: (Intent.Kind, [String: String]) -> Void
    private let keysBudgets: KeysBudgetsModel
    private let ledger: LedgerModel
    private let credits: CreditsModel
    private let reports: ReportsSurface
    private let snapshot: StatusSnapshot
    private let standings: [ProviderStanding]
    private let budgetEditor: (ProviderDescriptorLite) -> BudgetEditorModel
    /// Where a refusal card's way out sends the person. A closure rather than the
    /// selection binding because this view is constructed with a section, not
    /// with the sidebar's state, and giving it write access to that state would
    /// let any section move the sidebar for any reason.
    private let onNavigate: (ShellSection) -> Void
    /// The fleet this launch joined; see `RootWindow.fleetId`.
    private let fleetId: String?
    /// Leaving the fleet; see `RootWindow.onUnpair`.
    private let onUnpair: () -> Void
    /// The Fleet section's pairing panel, or nil where nothing has resolved one.
    ///
    /// Optional so every existing construction site of this view is unchanged — and
    /// because a Mac whose pairing position has not been read yet should draw the
    /// section it always drew rather than guess at one.
    private let pairing: PairingPanelModel?

    public init(
        section: ShellSection,
        settings: ShellSettings,
        sync: CloudSyncSettings,
        keysBudgets: KeysBudgetsModel = KeysBudgetsModel(rows: []),
        ledger: LedgerModel = .unloaded,
        credits: CreditsModel = .unloaded,
        reports: ReportsSurface = .unloaded,
        snapshot: StatusSnapshot = .empty,
        standings: [ProviderStanding] = [],
        pairing: PairingPanelModel? = nil,
        fleetId: String? = nil,
        budgetEditor: @escaping (ProviderDescriptorLite) -> BudgetEditorModel
            = { BudgetEditorModel(descriptor: $0, limitCents: 0) },
        onNavigate: @escaping (ShellSection) -> Void = { _ in },
        onUnpair: @escaping () -> Void = {},
        onIntent: @escaping (Intent.Kind, [String: String]) -> Void
    ) {
        self.section = section
        self.settings = settings
        self.sync = sync
        self.keysBudgets = keysBudgets
        self.ledger = ledger
        self.credits = credits
        self.reports = reports
        self.snapshot = snapshot
        self.standings = standings
        self.pairing = pairing
        self.fleetId = fleetId
        self.budgetEditor = budgetEditor
        self.onNavigate = onNavigate
        self.onUnpair = onUnpair
        self.onIntent = onIntent
    }

    public var body: some View {
        // An explicit `@ViewBuilder` property rather than a `Group`. With four
        // branches the compiler stopped inferring `Group`'s content type and
        // resolved it against `TableColumn` instead, which fails with an error
        // naming generic parameters that appear nowhere in this file.
        content
    }

    /// Where the refusal card's three ways out go.
    ///
    /// Two of them move the person somewhere they can act; the third changes
    /// nothing and is a statement of when the ceiling resets. Nothing here
    /// performs anything — the shell records intent and navigates, and that is
    /// all it can do.
    private func wayOut(_ way: RefusalCardModel.WayOut) {
        switch way {
        case .raiseLimit:
            // The Keys section, where the ceiling lives. Deep-linking straight
            // into the sheet would need a second way to open it, and the mock
            // draws one.
            onNavigate(.keys)
        case .chooseAnotherRunner:
            onNavigate(.research)
        case .wait:
            // Deliberately nothing. It states when the period resets; a control
            // that pretended to schedule something would be inventing a feature.
            break
        }
    }

    @ViewBuilder
    private var content: some View {
        if section == .settings {
            SettingsView(settings: settings, sync: sync)
        } else if section == .fleet, let pairing {
            // The pairing half of this section is real now; the fleet LIST — other
            // devices, rename, unpair — is still `DOS-pairing`'s, so its shell line
            // stays below.
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.md) {
                    PairingPanel(
                        model: pairing,
                        machineName: snapshot.machine.name,
                        reportCount: reports.model.hasLoaded ? reports.model.rows.count : nil,
                        fleetId: fleetId,
                        onPair: { onIntent(.pairThisMac, [:]) },
                        onUnpair: onUnpair
                    )
                    // Only once this Mac is in a fleet. "Only this Mac" is a claim
                    // about a fleet, and before pairing there is not one to describe.
                    if case .unpaired = pairing.state {} else {
                        HairlineDivider()
                        if let copy = section.emptyState {
                            EmptyBlock(copy) { onIntent(.shellDidActivate, [:]) }
                        }
                        if let owner = section.ownedBy {
                            Text("This section is the shell. \(owner) fills it in.")
                                .font(theme.mono)
                                .foregroundStyle(theme.inkFaint)
                        }
                    }
                }
                .padding(Spacing.lg)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        } else if section == .reports {
            // Unconditional, unlike the three sections below, and the difference
            // is the point. Those fall through to the shell's empty state until
            // their data has been read; this section OWNS its unloaded state and
            // draws the mock's skeleton for it. Falling through here would show
            // "No reports yet" before the library had been opened, which is the
            // claim `ReportsModel.State` exists to keep the shell from making.
            ReportsSection(surface: reports) { onIntent(.startResearch, [:]) }
        } else if section == .research {
            // Unconditional, where this used to read `section == .research &&
            // snapshot.runners.contains(where: \.selectable)`. That condition
            // switched on runner availability alone, so `RunInFlightView` and
            // `RunStoppedView` — both built and both tested — had no production
            // caller and a person watching a run had nowhere to watch it
            // (`DOS-run-host` §9.8).
            //
            // The condition is not gone: it moved into
            // `ResearchBoard.showsComposer`, alongside the live-run state it now
            // has to be weighed against. A CLI uninstalled mid-run must not stop
            // the section drawing the run that is still executing.
            ResearchSection(
                snapshot: snapshot,
                standings: standings,
                onWayOut: wayOut,
                onIntent: onIntent
            )
        } else if section == .keys && !keysBudgets.isEmpty {
            // The shell's empty state stands until this Mac actually holds a
            // key or a ceiling; after that the real board replaces it.
            KeysBudgetsView(
                model: keysBudgets,
                onSetKey: { _ in onIntent(.providerKeyChanged, [:]) },
                editor: budgetEditor,
                // The payload the sheet composed. Before this the control
                // recorded `setBudget` with an EMPTY one, which is why nothing on
                // this Mac ever produced a ceiling.
                onBudgetIntent: { onIntent(.setBudget, $0) }
            )
        } else if section == .ledger && ledger.hasLoaded {
            // The shell's empty state stands until the ledger has actually been
            // read. `unloaded` is not `empty`: telling a user they have no
            // transactions when the truth is that nothing has been fetched says
            // their spending history is gone.
            LedgerView(model: ledger) { _ in onIntent(.loadOlderTransactions, [:]) }
        } else if section == .credits && credits.hasLoaded {
            // The shell's empty state stands until the account's entitlement has
            // actually been read. `unloaded` is not `notSubscribed`: telling
            // somebody their plan does not include credits, when the truth is
            // that we have not asked yet, is a claim we have no basis for.
            CreditsView(
                model: credits,
                onTopUp: { _ in onIntent(.startTopUp, [:]) },
                onSeePlans: { onIntent(.seePlans, [:]) }
            )
        } else if let copy = section.emptyState {
            ScrollView {
                VStack(alignment: .leading, spacing: Spacing.md) {
                    // The empty state's own action can only record an intent with
                    // no payload, and an intent with no question is not a request.
                    // So it takes the person to the composer rather than pretending
                    // to start something.
                    EmptyBlock(copy) { onIntent(.shellDidActivate, [:]) }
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
