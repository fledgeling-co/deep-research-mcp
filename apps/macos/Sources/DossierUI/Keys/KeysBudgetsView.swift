import AppCore
import SwiftUI

/// Keys & budgets — the mock's `#keys` section, at window scale.
///
/// Four card treatments: set, warned, breached, and the dashed "not set" row
/// with its `Get a key ↗` link. Every decision comes from `KeysBudgetsModel`,
/// which `swift test` asserts directly, so this file is layout and nothing else.
///
/// **This viewport spends no filled proof-red.** Every control is a text or
/// ghost button, exactly as the mock draws them. It matters more here than
/// elsewhere: a breached card already carries an `--error` border and wash, and
/// a filled proof-red beside it would ask the reader to rank two reds.
public struct KeysBudgetsView: View {
    @Environment(\.theme) private var theme

    private let model: KeysBudgetsModel
    private let onSetKey: (ProviderDescriptorLite) -> Void
    private let onEditBudget: (ProviderDescriptorLite) -> Void

    public init(
        model: KeysBudgetsModel,
        onSetKey: @escaping (ProviderDescriptorLite) -> Void,
        onEditBudget: @escaping (ProviderDescriptorLite) -> Void
    ) {
        self.model = model
        self.onSetKey = onSetKey
        self.onEditBudget = onEditBudget
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.md) {
                Text(
                    "Every key carries its own budget. Four keys is four independent budgets, "
                        + "each with its own spend, limit and period."
                )
                .font(theme.chrome)
                .foregroundStyle(theme.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)

                ForEach(model.rows) { row in
                    ProviderCard(row: row, onSetKey: onSetKey, onEditBudget: onEditBudget)
                }
            }
            .padding(Spacing.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct ProviderCard: View {
    @Environment(\.theme) private var theme

    let row: KeysBudgetsModel.Row
    let onSetKey: (ProviderDescriptorLite) -> Void
    let onEditBudget: (ProviderDescriptorLite) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            HStack(alignment: .top, spacing: Spacing.sm) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 5) {
                        Text(row.descriptor.label)
                            .font(theme.chromeEmphasis)
                        if !row.presence.isSet {
                            Text("— not set")
                                .font(theme.mono)
                                .foregroundStyle(theme.inkFaint)
                        }
                    }
                    if let masked = row.presence.maskedKey {
                        // The last four and a fixed bullet run. Never the key.
                        Text(masked)
                            .font(theme.mono)
                            .foregroundStyle(theme.inkFaint)
                            .textSelection(.disabled)
                    } else if let note = row.descriptor.optionalNote {
                        Text(note)
                            .font(theme.chrome)
                            .foregroundStyle(theme.inkMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: Spacing.sm)
                Chip(row.chip.title, tone: chipTone(row.chip.tone))
            }

            if row.hasBudget {
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text("Monthly budget")
                            .font(theme.mono)
                            .foregroundStyle(theme.inkMuted)
                        Spacer()
                        Text(row.pair)
                            .font(theme.mono)
                            .foregroundStyle(amountColour)
                    }
                    // Track plus ink fill, or a hatch at the ceiling. The style
                    // comes from BudgetPresentation, which has no red case.
                    BudgetMeter(style: row.presentation.style)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(row.descriptor.label) budget, \(row.pair)\(breachSuffix)")
            }

            if let status = row.statusLine {
                Text(status)
                    .font(theme.mono)
                    .foregroundStyle(statusColour)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: Spacing.sm) {
                if let footnote = row.warnFootnote {
                    Text(footnote)
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                } else {
                    Text("No budget set — runs are never refused for spend")
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                }
                Spacer(minLength: Spacing.sm)
                // The console link sits on the row because a stranger with no
                // key is the common case (DESIGN.md §7).
                Link("Get a key ↗", destination: URL(string: row.descriptor.consoleURL)!)
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkSecondary)
                ShellButton(row.presence.isSet ? "Replace key" : "Add key", style: .text) {
                    onSetKey(row.descriptor)
                }
                ShellButton(row.editTitle, style: .ghost) {
                    onEditBudget(row.descriptor)
                }
            }
        }
        .padding(Spacing.md)
        .background(cardBackground)
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .strokeBorder(cardBorder, style: cardStroke)
        )
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
    }

    private var breachSuffix: String {
        switch row.tone {
        case .breached: return ", over budget"
        case .warning: return ", close to the limit"
        case .normal: return ""
        }
    }

    private func chipTone(_ tone: KeysBudgetsModel.Row.ChipTone) -> Chip.Tone {
        switch tone {
        case .neutral: return .neutral
        case .ok: return .ok
        case .warning: return .warning
        case .error: return .error
        }
    }

    /// A breached card is a red WASH. The bar underneath it stays hatched.
    private var cardBackground: Color {
        row.tone == .breached ? theme.wash(.error) : theme.paper
    }

    private var cardBorder: Color {
        switch row.tone {
        case .breached: return theme.semantic(.error)
        case .warning: return theme.semantic(.warning)
        case .normal: return row.presence.isSet || row.hasBudget ? theme.rule : theme.ruleStrong
        }
    }

    /// The absent row is dashed, as the mock draws it.
    private var cardStroke: StrokeStyle {
        row.presence.isSet || row.hasBudget
            ? StrokeStyle(lineWidth: 1)
            : StrokeStyle(lineWidth: 1, dash: [4, 4])
    }

    /// On a wash, take the matching ink — the base semantic colours are sized
    /// for borders and dots and fall under 4.5:1 as small text on their own wash.
    private var amountColour: Color {
        switch row.tone {
        case .breached: return theme.ink(on: .error)
        case .warning: return theme.ink(on: .warning)
        case .normal: return theme.ink
        }
    }

    private var statusColour: Color {
        row.tone == .breached ? theme.ink(on: .error) : theme.ink(on: .warning)
    }
}
