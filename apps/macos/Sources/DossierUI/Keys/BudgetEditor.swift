import SwiftUI
import AppCore

/// The sheet behind `Set a budget`, `Edit budget` and `Raise limit`.
///
/// Those three controls have been on the Keys & budgets screen since it was
/// drawn and none of them opened anything — the button recorded a `setBudget`
/// intent with an **empty payload** into a router that discarded it. This is the
/// surface that gives them a payload, and it is the only thing on this Mac that
/// produces a spending ceiling.
///
/// Every decision is `BudgetEditorModel`'s, so this file is layout. In particular
/// the parse is there: `$17.40` has no binary representation, and a ceiling one
/// cent below the one a person typed refuses runs for a reason nothing on screen
/// could explain.
///
/// **This sheet spends no filled proof-red.** `Save budget` is `--ink` filled,
/// which is emphasis without alarm. The screen it opens over spends none either
/// — a breached card already carries an `--error` border and wash — and a sheet
/// drawn on top of that inherits the argument exactly.
public struct BudgetEditor: View {
    @Environment(\.theme) private var theme

    private let model: BudgetEditorModel
    private let onSave: ([String: String]) -> Void
    private let onClear: ([String: String]) -> Void
    private let onCancel: () -> Void

    @State private var amount: String
    @State private var threshold: Double
    @State private var problem: String?

    public init(
        model: BudgetEditorModel,
        onSave: @escaping ([String: String]) -> Void,
        onClear: @escaping ([String: String]) -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.model = model
        self.onSave = onSave
        self.onClear = onClear
        self.onCancel = onCancel
        _amount = State(initialValue: model.amountFieldValue)
        _threshold = State(initialValue: model.warnThreshold)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            Text(model.title)
                .font(theme.chromeEmphasis)
                .foregroundStyle(theme.ink)

            VStack(alignment: .leading, spacing: Spacing.xxs) {
                Lab("Ceiling")
                TextField(BudgetEditorModel.amountFieldPrompt, text: $amount)
                    .textFieldStyle(.roundedBorder)
                    .font(theme.mono)
                    .accessibilityLabel("Monthly ceiling for \(model.descriptor.label)")
                Text(model.hasBudget
                    ? BudgetEditorModel.ceilingNote
                    : BudgetEditorModel.noCeilingNote)
                    .font(theme.monoSmall)
                    .foregroundStyle(theme.inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(alignment: .leading, spacing: Spacing.xxs) {
                Lab("Period")
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(BudgetEditorModel.periodTitle)
                            .font(theme.chromeEmphasis)
                            .foregroundStyle(theme.ink)
                        Text(model.periodLine)
                            .font(theme.monoSmall)
                            .foregroundStyle(theme.inkFaint)
                    }
                    Spacer(minLength: Spacing.sm)
                    // Stated, not offered. `packages/contract` carries one
                    // selectable period and records that widening the accepted
                    // set before a picker existed was a reachable 500.
                    Chip("Fixed", tone: .neutral)
                }
            }

            VStack(alignment: .leading, spacing: Spacing.xxs) {
                Lab("Warn me at")
                Picker("", selection: $threshold) {
                    ForEach(BudgetEditorModel.offeredThresholds, id: \.self) { value in
                        Text(BudgetEditorModel.thresholdTitle(value)).tag(value)
                    }
                }
                .labelsHidden()
                .accessibilityLabel("Warn me at")
                Text(BudgetEditorModel.thresholdNote)
                    .font(theme.monoSmall)
                    .foregroundStyle(theme.inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let problem {
                // A warning wash, not an error one: nothing is broken and nothing
                // was changed — the person has been asked to type it again.
                Text(problem)
                    .font(theme.chrome)
                    .foregroundStyle(theme.ink(on: .warning))
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(Spacing.xs)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(theme.wash(.warning))
                    .overlay(
                        RoundedRectangle(cornerRadius: Radius.control)
                            .strokeBorder(theme.semantic(.warning), lineWidth: 1)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: Radius.control))
            }

            HStack {
                if model.hasBudget {
                    // Text, not ghost. Somebody removing their own ceiling needs
                    // no encouragement and no alarm.
                    ShellButton("Clear this budget", style: .text) {
                        onClear(model.clearPayload)
                    }
                }
                Spacer()
                ShellButton("Cancel", style: .text, action: onCancel)
                ShellButton("Save budget", style: .primary, action: save)
            }
        }
        .padding(Spacing.lg)
        .frame(width: 420)
        .background(theme.paper)
    }

    private func save() {
        switch model.savePayload(amount: amount, threshold: threshold) {
        case let .success(payload):
            problem = nil
            onSave(payload)
        case let .failure(invalid):
            // The sheet stays open with the old ceiling intact. Closing on a
            // value nothing accepted would look exactly like saving one.
            problem = invalid.message
        }
    }
}
