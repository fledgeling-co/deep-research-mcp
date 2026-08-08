import AppCore
import SwiftUI

/// The Ledger — the mock's `#ledger` section, at window scale.
///
/// A period bar, hairline-ruled rows of three lines and a right-aligned mono
/// amount, and the sentence that says where the numbers came from. Every
/// decision comes from `LedgerModel`, which `swift test` asserts directly, so
/// this file is layout and nothing else.
///
/// **This viewport spends no filled proof-red at all.** The design contract
/// allows one per viewport, spent on the primary action *or* the active state;
/// a ledger is a read surface with neither. Nothing below sets an accent
/// background.
///
/// **And there is no dark terminal block here, no pulsing dot and no bar.**
/// Those depict a run executing. A `committed` row is money that has been
/// reserved, and it says so in its mono meta line — which is a fact about the
/// ledger rather than a live view of a job.
public struct LedgerView: View {
    @Environment(\.theme) private var theme

    private let model: LedgerModel
    private let onLoadOlder: (String) -> Void

    public init(model: LedgerModel, onLoadOlder: @escaping (String) -> Void) {
        self.model = model
        self.onLoadOlder = onLoadOlder
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.sm) {
                Text("Every transaction is labelled with what it bought.")
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)

                periodBar

                if model.isEmpty {
                    emptyState
                } else {
                    ForEach(model.rows) { row in
                        LedgerRowView(row: row)
                        HairlineDivider()
                    }
                }

                pager

                Text(model.basisNote)
                    .font(theme.monoLabel)
                    .foregroundStyle(theme.inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Spacing.xs)
            }
            .padding(Spacing.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var periodBar: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(model.periodHeading)
                .font(theme.monoLabel)
                .textCase(.uppercase)
                .tracking(0.08 * Typography.monoLabelSize)
                // Not inkFaint: this is a heading and the row meta below it is
                // the faint register. Two tones one step apart stop reading as
                // a hierarchy at all.
                .foregroundStyle(theme.inkSecondary)
            Spacer()
            Text(model.periodTotal)
                .font(theme.monoSmall)
                .foregroundStyle(theme.ink)
        }
        .padding(.bottom, Spacing.sm)
        .overlay(alignment: .bottom) { theme.ruleStrong.frame(height: 1) }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text("No transactions yet")
                .font(theme.chromeEmphasis)
            Text(
                "Every run that costs anything lands here, labelled with its title and its "
                    + "one-line summary, so a row says what you bought. A run that costs "
                    + "nothing still appears, at $0.00."
            )
            .font(theme.chrome)
            .foregroundStyle(theme.inkSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, Spacing.lg)
    }

    @ViewBuilder
    private var pager: some View {
        if model.nextCursor != nil || model.showing != nil {
            HStack(spacing: Spacing.sm) {
                if let cursor = model.nextCursor {
                    ShellButton("Load older", style: .ghost) { onLoadOlder(cursor) }
                }
                Spacer()
                if let showing = model.showing {
                    Text(showing)
                        .font(theme.monoLabel)
                        .foregroundStyle(theme.inkFaint)
                }
            }
            .padding(.top, Spacing.xxs)
        }
    }
}

/// One transaction: title, summary, mono meta, and the amount in its column.
private struct LedgerRowView: View {
    @Environment(\.theme) private var theme

    let row: LedgerModel.Row

    var body: some View {
        HStack(alignment: .top, spacing: Spacing.sm) {
            VStack(alignment: .leading, spacing: 3) {
                Text(row.title)
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                // Never dropped for width. A row without its summary is the
                // bare debit this section exists to abolish, so it truncates
                // to one line rather than disappearing.
                Text(row.summary)
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkMuted)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Text(row.meta)
                    .font(theme.monoLabel)
                    .foregroundStyle(theme.inkFaint)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Text(row.amount)
                .font(theme.monoSmall)
                // A fixed column so the decimal points line up down the list,
                // which is what makes a column of money scannable at all.
                .frame(width: 76, alignment: .trailing)
                .foregroundStyle(row.amountStyle == .faint ? theme.inkFaint : theme.ink)
        }
        .padding(.vertical, Spacing.xs)
        .accessibilityElement(children: .combine)
        // Screen readers get the words and the money in one utterance rather
        // than four fragments, and the amount is never announced alone.
        .accessibilityLabel("\(row.title). \(row.summary). \(row.meta). \(row.amount)")
    }
}
