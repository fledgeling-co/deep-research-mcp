import SwiftUI
import AppCore

/// The menu bar panel — a real surface, not a menu of links to window sections (R1).
///
/// 396pt wide (the mock's measured width, inside DESIGN.md's 360–420 range), paper
/// ground, hairlines. Every line it draws comes from `PopoverModel`, which is a pure
/// function of the status snapshot; this file adds pixels and nothing else.
public struct PopoverView: View {
    @Environment(\.theme) private var theme

    private let model: PopoverModel
    private let onStartResearch: () -> Void
    private let onOpenWindow: () -> Void

    public init(
        model: PopoverModel,
        onStartResearch: @escaping () -> Void,
        onOpenWindow: @escaping () -> Void
    ) {
        self.model = model
        self.onStartResearch = onStartResearch
        self.onOpenWindow = onOpenWindow
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            notices
            attention
            switch model.mode {
            case let .live(runs):
                liveBody(runs)
            case let .idle(lastFinished, spend):
                idleBody(lastFinished: lastFinished, spend: spend)
            }
            actions
            if let fleet = model.fleetSummary {
                footer(fleet)
            }
        }
        .padding(.horizontal, Spacing.md)
        .padding(.vertical, Spacing.sm + 2)
        .frame(width: WindowMetrics.popoverWidth)
        .background(theme.paper)
    }

    // MARK: - Header

    private var header: some View {
        HStack {
            Lab(model.machineLabel)
            Spacer(minLength: Spacing.xs)
            Chip(model.keyedChipTitle, tone: model.keyed ? .ok : .neutral, dot: model.keyed)
        }
        .padding(.bottom, Spacing.sm)
    }

    /// Stale, degraded and offline all say what they are. None of them is a filled
    /// red — the panel's one red is the primary action.
    @ViewBuilder
    private var notices: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            if let text = model.degradedNotice { ShellNotice(text, wash: .error) }
            if let text = model.staleNotice { ShellNotice(text) }
            if let text = model.offlineNotice { ShellNotice(text) }
        }
        .padding(.bottom, (model.degradedNotice ?? model.staleNotice ?? model.offlineNotice) == nil ? 0 : Spacing.sm)
    }

    // MARK: - Attention

    /// What the menu bar's dot is about.
    ///
    /// Above the runs, because a person opening this panel because a dot appeared
    /// is looking for the dot's cause. Every row carries a chip **and** a
    /// sentence: colour alone says nothing to a person who cannot see it, and the
    /// panel is monochrome by design anyway.
    ///
    /// No filled red here. The panel's one red moment is `Start research`, and a
    /// refused request is not a more urgent thing than the button.
    @ViewBuilder
    private var attention: some View {
        if !model.attention.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Lab("Needs attention · \(model.attention.count)")
                    .padding(.bottom, 6)
                ForEach(Array(model.attention.enumerated()), id: \.element.id) { index, row in
                    attentionRow(row)
                    if index < model.attention.count - 1 { HairlineDivider() }
                }
            }
            .padding(.bottom, Spacing.sm)
        }
    }

    private func attentionRow(_ row: PopoverModel.AttentionRow) -> some View {
        HStack(alignment: .top, spacing: Spacing.sm) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                Text(row.detail)
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: Spacing.xs)
            Chip(row.chipTitle, tone: row.isWarning ? .warning : .neutral)
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(row.title). \(row.detail)")
    }

    // MARK: - Live

    private func liveBody(_ runs: [PopoverModel.RunRow]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Lab("Running · \(runs.count)")
                .padding(.bottom, 6)
            ForEach(Array(runs.enumerated()), id: \.element.id) { index, run in
                runRow(run)
                if index < runs.count - 1 { HairlineDivider() }
            }
            if !model.budgets.isEmpty {
                Lab("Budgets")
                    .padding(.top, Spacing.md)
                    .padding(.bottom, Spacing.xs)
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(model.budgets) { budgetRow($0) }
                }
            }
        }
    }

    private func runRow(_ run: PopoverModel.RunRow) -> some View {
        HStack(spacing: Spacing.sm) {
            StatusDot(run.isRetrying ? .warn : .live)
            VStack(alignment: .leading, spacing: 2) {
                Text(run.title)
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Text(run.detail)
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                    .lineLimit(1)
            }
            Spacer(minLength: Spacing.xs)
            // A band, never a quote.
            Text(run.cost)
                .font(theme.mono)
                .foregroundStyle(theme.inkMuted)
        }
        .padding(.vertical, 11)
    }

    private func budgetRow(_ budget: PopoverModel.BudgetRow) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(budget.provider)
                    .font(theme.mono)
                    .foregroundStyle(theme.inkSecondary)
                Spacer(minLength: Spacing.xs)
                Text(budget.amounts)
                    .font(theme.mono)
                    .foregroundStyle(amountColor(budget.presentation.tone))
            }
            BudgetMeter(style: budget.presentation.style)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(budget.provider) budget, \(budget.amounts)\(toneSuffix(budget.presentation.tone))")
    }

    /// A breached row carries `--error` on its *text*, which is legal; what it must
    /// never carry is a red-filled bar, which `MeterStyle` cannot express.
    private func amountColor(_ tone: BudgetTone) -> Color {
        switch tone {
        case .normal: return theme.inkMuted
        case .warning: return theme.ink(on: .warning)
        case .breached: return theme.ink(on: .error)
        }
    }

    private func toneSuffix(_ tone: BudgetTone) -> String {
        switch tone {
        case .normal: return ""
        case .warning: return ", approaching its limit"
        case .breached: return ", over budget"
        }
    }

    // MARK: - Idle

    private func idleBody(lastFinished: String?, spend: PopoverModel.SpendSummary?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(spacing: 6) {
                Lab("No runs in flight")
                if let lastFinished {
                    Text(lastFinished)
                        .font(theme.chrome)
                        .foregroundStyle(theme.inkMuted)
                        .multilineTextAlignment(.center)
                }
            }
            .padding(.vertical, 22)
            .padding(.horizontal, Spacing.md)
            .frame(maxWidth: .infinity)
            .overlay(
                RoundedRectangle(cornerRadius: Radius.card)
                    .strokeBorder(theme.ruleStrong, style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
            )

            if let spend {
                Lab("Spent this month")
                    .padding(.top, Spacing.md)
                    .padding(.bottom, Spacing.xs)
                HStack {
                    Text(spend.spent)
                        .font(theme.monoSmall)
                        .foregroundStyle(theme.ink)
                    Spacer(minLength: Spacing.xs)
                    Text(spend.context)
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                }
                BudgetMeter(style: spend.presentation.style)
                    .padding(.top, 6)
            }
        }
    }

    // MARK: - Actions and footer

    private var actions: some View {
        HStack(spacing: Spacing.xs) {
            // This surface's ONE filled red (DESIGN.md §2). It records an intent;
            // the feature that performs research consumes it.
            ShellButton(PopoverModel.primaryAction, style: .proof, action: onStartResearch)
            ShellButton(PopoverModel.secondaryAction, style: .ghost, action: onOpenWindow)
                .fixedSize()
        }
        .padding(.top, Spacing.md)
    }

    private func footer(_ fleet: String) -> some View {
        VStack(spacing: 0) {
            HairlineDivider()
                .padding(.top, Spacing.sm)
            HStack {
                Text(fleet)
                    .font(theme.mono)
                    .foregroundStyle(theme.inkFaint)
                Spacer(minLength: Spacing.xs)
                if let synced = model.syncedAt {
                    Text(synced)
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                }
            }
            .padding(.top, 10)
        }
    }
}
