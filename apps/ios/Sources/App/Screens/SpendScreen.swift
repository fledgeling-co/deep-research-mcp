import SwiftUI
import DossierKit

/// Balances above transactions, and a transaction that says what it bought.
///
/// **Every string on the ledger half comes from `DossierKit.LedgerRow`.** The
/// brief's criterion is that one account's spend reads the same on the Mac, the
/// phone and the web; a screen that assembled its own meta line would satisfy
/// that only until somebody edited one of the three.
struct SpendScreen: View {
    @Environment(\.theme) private var theme
    @ObservedObject var store: AppStore

    var body: some View {
        Screen(.spend, eyebrow: periodEyebrow, refresh: { await store.refreshSpend() }) {
            balances
            transactions
            creditsBlock
        }
    }

    private var periodEyebrow: String {
        store.ledger.value?.summary.longLabel ?? "This period"
    }

    // MARK: - Balances

    @ViewBuilder
    private var balances: some View {
        Lab("Balances")
        switch store.budgets {
        case .idle, .loading:
            LoadableState(isLoading: true, error: nil)
        case let .failed(error):
            LoadableState(isLoading: false, error: error)
        case let .loaded(rows), let .offline(.some(rows)):
            if rows.isEmpty {
                EmptyBlock(label: "No keys yet",
                           body: "Provider keys and their budgets are set on your Mac, and appear here.")
            } else {
                ForEach(rows) { row in BudgetRowView(row: row) }
            }
        case .offline(nil):
            LoadableState(isLoading: false, error: .offline)
        }
    }

    // MARK: - Transactions

    @ViewBuilder
    private var transactions: some View {
        Lab("Transactions").padding(.top, Spacing.xs)
        switch store.ledger {
        case .idle, .loading:
            LoadableState(isLoading: true, error: nil)
        case let .failed(error):
            LoadableState(isLoading: false, error: error)
        case let .loaded(page), let .offline(.some(page)):
            if page.entries.isEmpty && page.summary.runCount == 0 {
                EmptyBlock(label: "Nothing spent yet",
                           body: "Every run appears here with its own title and summary, so you see what you bought.")
            } else {
                ForEach(page.entries, id: \.id) { entry in
                    LedgerRowView(entry: entry, zone: page.zone)
                }
                Text(page.summary.text)
                    .font(theme.mono).foregroundStyle(theme.inkSecondary)
                    .padding(.top, Spacing.xxs)
                Text(page.basisNote)
                    .font(theme.monoLabel).foregroundStyle(theme.inkFaint)
            }
        case .offline(nil):
            LoadableState(isLoading: false, error: .offline)
        }
    }

    // MARK: - Credits

    @ViewBuilder
    private var creditsBlock: some View {
        if case let .loaded(view) = store.credits {
            Lab("Credits").padding(.top, Spacing.xs)
            switch view {
            case let .entitled(entitled):
                Card {
                    HStack {
                        Text(entitled.balanceText).font(theme.monoClock).foregroundStyle(theme.ink)
                        Spacer()
                        Text(entitled.runsEstimate).font(theme.monoLabel).foregroundStyle(theme.inkFaint)
                    }
                    Text(entitled.spendRule)
                        .font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
                        .padding(.top, Spacing.xxs)
                }
            case let .notSubscribed(gated):
                // **No balance and no top-up button at all.** Showing somebody a
                // $0.00 they cannot add to is the disabled control the brief
                // forbids wearing a different hat; the gate is stated instead.
                Card {
                    Text(gated.reason)
                        .font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
                        .fixedSize(horizontal: false, vertical: true)
                    NavigationLink { PaywallScreen(store: store) } label: {
                        Text(gated.action)
                            .font(theme.chrome)
                            .foregroundStyle(theme.ink)
                            .frame(minHeight: Layout.minimumTarget)
                    }
                }
            }
        }
    }
}

/// One provider's key state and its budget.
///
/// The meter is `DossierKit.BudgetMeter`, whose `BudgetMeterStyle` has no red
/// case — so a breach here is hatched and carries its role by hatch, chip and
/// wash. There is no branch in this view that could paint a filled red bar.
struct BudgetRowView: View {
    @Environment(\.theme) private var theme
    let row: WireBudgetRow

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xxs) {
            HStack {
                Text(row.providerLabel.uppercased())
                    .font(theme.monoLabel)
                    .tracking(TypeScale.monoLabelTracking * TypeScale.caption)
                    .foregroundStyle(theme.inkSecondary)
                Spacer()
                Text(row.pair)
                    .font(theme.mono)
                    .foregroundStyle(amountColour)
            }
            if row.budget != nil {
                BudgetMeter(position: row.position, palette: theme.palette)
                    .frame(height: 5)
            }
            HStack(spacing: Spacing.xxs) {
                Chip(keyChip, tone: row.keyState == .absent ? nil : .ok)
                if row.position.tone == .breached {
                    Chip("Over the limit", tone: .error)
                } else if row.position.tone == .warning {
                    Chip("Near the limit", tone: .warning)
                }
                Spacer(minLength: 0)
                Text(row.periodResetLabel).font(theme.monoLabel).foregroundStyle(theme.inkFaint)
            }
        }
        .padding(.vertical, Spacing.xxs)
        .accessibilityElement(children: .combine)
    }

    /// Colour is never the only carrier: the chip above says it in words.
    private var amountColour: Color {
        switch row.position.tone {
        case .normal: return theme.inkMuted
        case .warning: return theme.semantic(.warning)
        case .breached: return theme.semantic(.error)
        }
    }

    private var keyChip: String {
        switch row.keyState {
        case .absent: return "No key"
        case .heldLocally: return "On a Mac"
        case .heldInCloud: return "Held for cloud runs"
        case .synced: return "Sealed in your account"
        }
    }
}

/// A transaction. Title, summary, mono meta, mono amount — and never a bare
/// amount and a timestamp.
struct LedgerRowView: View {
    @Environment(\.theme) private var theme
    let entry: LedgerEntry
    let zone: String

    var body: some View {
        HairlineRow {
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.label.title)
                    .font(theme.chromeEmphasis).foregroundStyle(theme.ink)
                    .multilineTextAlignment(.leading)
                Text(entry.label.summary)
                    .font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
                    .fixedSize(horizontal: false, vertical: true)
                Text(LedgerRow.metaLine(entry, zone: zone))
                    .font(theme.monoLabel).foregroundStyle(theme.inkFaint)
            }
            Spacer(minLength: Spacing.xs)
            Text(LedgerRow.amount(entry))
                .font(theme.mono)
                .foregroundStyle(LedgerRow.amountStyle(entry) == .faint ? theme.inkFaint : theme.ink)
        }
    }
}
