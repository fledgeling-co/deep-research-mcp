import AppCore
import SwiftUI

/// The Reports section — the mock's `#reports`, at window scale.
///
/// **This viewport spends its one filled proof-red only when the list is
/// empty**, on the mock's own `Start research` button. A populated list spends
/// none: the domain chips are `--info` washes, which the accent budget exempts,
/// and DESIGN.md scopes `--info` to provenance — a domain count is exactly that.
/// `ReportsModel.accentBudget` is the oracle and `DesignRuleTests` drives it.
///
/// **There is no pulsing dot and no dark terminal block here.** Those depict a
/// run executing; a report is what a run left behind.
public struct ReportsView: View {
    @Environment(\.theme) private var theme

    private let model: ReportsModel
    private let onOpen: (String) -> Void
    private let onStartResearch: () -> Void

    public init(
        model: ReportsModel,
        onOpen: @escaping (String) -> Void,
        onStartResearch: @escaping () -> Void
    ) {
        self.model = model
        self.onOpen = onOpen
        self.onStartResearch = onStartResearch
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.sm) {
                Text("Every row carries its title and its one-line summary.")
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)

                if model.isOffline {
                    // Additive, never a replacement: a report on this Mac is
                    // readable either way.
                    ShellNotice(ReportsModel.offlineNotice, wash: .warning)
                }

                content
            }
            .padding(Spacing.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.state {
        case .unloaded:
            SkeletonList()
        case .empty:
            EmptyBlock(
                EmptyStateCopy(
                    label: "No reports yet",
                    body: "Your first run lands here with a title and a one-line summary, "
                        + "and stays readable offline.",
                    action: ReportsModel.emptyAction
                ),
                action: onStartResearch
            )
        case let .unreadable(message):
            ShellNotice(message, wash: .warning)
        case let .loaded(rows):
            ForEach(rows) { row in
                Button { onOpen(row.slug) } label: { ReportRowView(row: row) }
                    .buttonStyle(.plain)
                HairlineDivider()
            }
        }
    }
}

/// One report: title, summary, its domain count, and the date in its column.
struct ReportRowView: View {
    @Environment(\.theme) private var theme

    let row: ReportsModel.Row

    var body: some View {
        HStack(alignment: .top, spacing: Spacing.sm) {
            VStack(alignment: .leading, spacing: 3) {
                Text(row.title)
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                    .multilineTextAlignment(.leading)
                // Never dropped for width. A row without it is the bare filename
                // this section exists to abolish, so it truncates to one line
                // rather than disappearing.
                Text(row.summary)
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkMuted)
                    .lineLimit(1)
                    .truncationMode(.tail)
                if !row.isOnDevice {
                    // Stated, not hidden: this row opens to a notice rather than
                    // to prose, and saying so before the click is cheaper than
                    // after it.
                    Text("Not saved to this Mac")
                        .font(theme.monoLabel)
                        .foregroundStyle(theme.inkFaint)
                        .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Chip(row.domains, tone: .info)

            Text(row.date)
                .font(theme.monoLabel)
                // A fixed column, so the dates line up down the list.
                .frame(width: 74, alignment: .trailing)
                .foregroundStyle(theme.inkFaint)
        }
        .padding(.vertical, Spacing.xs)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        // The words and the provenance in one utterance, rather than four
        // fragments of which the first is a date.
        .accessibilityLabel("\(row.title). \(row.summary). \(row.domains). \(row.date).")
        .accessibilityAddTraits(.isButton)
    }
}

/// The mock's `#loading` frame: three ruled placeholder rows.
///
/// **The shimmer is gated on `MotionSettings`, not on a wildcard.** DESIGN.md §5
/// records that the macOS mock shipped exactly this bug — a `*{transition:none}`
/// block that looked like it covered the surface and did not, because an
/// `animation` runs straight through it. Here there is no wildcard to be wrong
/// about: under Reduce Motion the opacity simply never animates.
struct SkeletonList: View {
    @Environment(\.theme) private var theme
    @State private var dim = false

    /// The mock's own three rows and their widths.
    static let rows: [(Double, Double)] = [(0.62, 0.88), (0.48, 0.76), (0.55, 0.81)]

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            ForEach(Array(Self.rows.enumerated()), id: \.offset) { _, widths in
                VStack(alignment: .leading, spacing: 7) {
                    bar(widths.0, height: 11)
                    bar(widths.1, height: 9)
                }
            }
        }
        .opacity(dim ? 0.5 : 1)
        .onAppear {
            guard theme.motion.pulse == .breathing else { return }
            withAnimation(.easeInOut(duration: 1.4).repeatForever(autoreverses: true)) { dim = true }
        }
        .accessibilityElement()
        .accessibilityLabel("Loading reports")
    }

    private func bar(_ fraction: Double, height: Double) -> some View {
        GeometryReader { geo in
            RoundedRectangle(cornerRadius: 6)
                .fill(theme.paperDeep)
                .frame(width: geo.size.width * fraction, height: height)
        }
        .frame(height: height)
    }
}
