import SwiftUI
import AppCore
import DossierRunners

/// The mock's runner picker: a card of hairline-ruled rows, each with the runner's
/// label in chrome, its model line in mono, and an availability chip on the right.
///
/// Two rules this component is gated on, and the second is structural rather than
/// a matter of care:
///
/// - **An unavailable runner stays visible and disabled with the reason stated.**
///   There is no filter anywhere in this view. Every status handed in becomes a
///   row, and `RunnerStatus.availability` cannot express an unavailable runner
///   without a reason.
/// - **Zero filled-red moments.** The host screen ("New research") spends the one
///   on `Start research`, so a selected row is marked in ink. `accentBudget` says
///   so and `RunnerPickerTests` asserts it.
public struct RunnerPicker: View {
    @Environment(\.theme) private var theme

    private let rows: [Row]
    private let selectedId: String?
    private let select: (String) -> Void

    /// The probed shape, from `DossierRunners`. Used where a caller has statuses
    /// in hand rather than a published status file.
    public init(statuses: [RunnerStatus], selection: Binding<RunnerID?>) {
        rows = statuses.map(Row.init(status:))
        selectedId = selection.wrappedValue?.rawValue
        select = { raw in selection.wrappedValue = RunnerID(rawValue: raw) }
    }

    /// The published shape, from `status.json`.
    ///
    /// The Mac's composer reads what the **host** measured rather than probing:
    /// the shell may not run `claude --version`, because a UI that spawns probes
    /// is a UI that can hang on a wedged binary.
    ///
    /// Two entry points and one row renderer. A second picker drawn from the
    /// second shape is how the disabled-row treatment comes to be implemented
    /// twice and only one of them keeps its reason.
    public init(options: [StatusSnapshot.RunnerOption], selection: Binding<String?>) {
        rows = options.map(Row.init(option:))
        selectedId = selection.wrappedValue
        select = { selection.wrappedValue = $0 }
    }

    /// Declared, not implied. DESIGN.md §2 allows one filled red per viewport and
    /// this component claims none of it.
    public static var accentBudget: AccentBudget { AccentBudget() }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Lab("Runner")

            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 { HairlineDivider() }
                    RunnerRow(row: row, isSelected: selectedId == row.id) {
                        // Only a selectable runner can be chosen. An ambiguous one
                        // cannot be selected into, which is the acceptance criterion
                        // enforced at the point of interaction as well as in the type.
                        guard row.selectable else { return }
                        select(row.id)
                    }
                }
            }
            .padding(.horizontal, Spacing.sm)
            .background(theme.paper)
            .overlay(
                RoundedRectangle(cornerRadius: Radius.card).strokeBorder(theme.rule, lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: Radius.card))

            Text("An unavailable runner stays visible and says why — the reason is the actionable part.")
                .font(theme.mono)
                .foregroundStyle(theme.inkFaint)
        }
    }
}

/// What a row needs, from either shape.
///
/// Both initialisers above fill this and nothing else, so there is exactly one
/// answer to "what does a disabled row look like" no matter where the data came
/// from.
struct Row: Identifiable, Equatable {
    let id: String
    let label: String
    let modelLine: String
    let selectable: Bool
    let chipTitle: String
    /// Stated on the row that cannot be used. Empty for one that can.
    let detail: String
    let tone: Chip.Tone

    init(status: RunnerStatus) {
        id = status.id.rawValue
        label = status.descriptor.label
        modelLine = status.descriptor.modelLine
        selectable = status.isSelectable
        chipTitle = status.chipTitle
        detail = status.isSelectable ? "" : status.detail
        tone = RunnerRowPresentation.chipTone(for: status.state)
    }

    init(option: StatusSnapshot.RunnerOption) {
        id = option.id
        label = option.label
        modelLine = option.modelLine
        selectable = option.selectable
        chipTitle = option.chipTitle
        detail = option.detail
        tone = RunnerRowPresentation.chipTone(for: option.tone)
    }
}

/// One row. Kept separate so the disabled treatment is one decision in one place.
struct RunnerRow: View {
    @Environment(\.theme) private var theme

    let row: Row
    let isSelected: Bool
    let select: () -> Void

    var body: some View {
        Button(action: select) {
            HStack(alignment: .top, spacing: Spacing.sm) {
                // The selection mark is ink, never proof-red: the viewport's one
                // filled red belongs to the host screen's primary action.
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(isSelected ? theme.ink : theme.inkFaint)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                    Text(row.label)
                        .font(theme.chromeEmphasis)
                        .foregroundStyle(theme.ink)
                    Text(row.modelLine)
                        .font(theme.mono)
                        .foregroundStyle(theme.inkFaint)
                    // The reason, on the row that cannot be used. Shown rather than
                    // hidden behind a tooltip — a reason nobody can see is not stated.
                    //
                    // `--ink-muted`, not `ink(on:)`: this row's ground is `--paper`,
                    // and the `*-ink` tokens are sized for a semantic wash. DESIGN.md
                    // measures `--ink-muted` at 4.80–5.49 across paper, shade, deep
                    // and all four washes, which is the point of that token.
                    if !row.selectable, !row.detail.isEmpty {
                        Text(row.detail)
                            .font(theme.mono)
                            .foregroundStyle(theme.inkMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                Spacer(minLength: Spacing.xs)
                Chip(row.chipTitle, tone: row.tone)
            }
            .padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!row.selectable)
        // Dimmed, never hidden — the mock's `opacity:.55` on its disabled row.
        .opacity(RunnerRowPresentation.opacity(selectable: row.selectable))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(row.label), \(row.modelLine), \(row.chipTitle)")
        // State is never carried by colour alone: the reason is in the label too.
        .accessibilityValue(row.selectable ? (isSelected ? "Selected" : "Available") : row.detail)
        .accessibilityAddTraits(isSelected ? [.isSelected, .isButton] : .isButton)
    }

}

/// The row's two presentation decisions, as functions so `RunnerPickerTests` can
/// assert them. A SwiftUI body is not an oracle.
enum RunnerRowPresentation {
    /// The mock's `opacity:.55` on its disabled row. Dimmed, never hidden.
    static let dimmed: Double = 0.55

    static func opacity(selectable: Bool) -> Double { selectable ? 1 : dimmed }

    static func chipTone(for state: RunnerState) -> Chip.Tone {
        switch state {
        case .ready: return .ok
        // A binary that resolves and cannot prove what it is is a warning, not a
        // neutral absence: something IS there, and that is why it is refused.
        case .ambiguous: return .warning
        case .presentUnauthed, .absent: return .neutral
        }
    }

    /// The published tone, which `RunnerProjection` resolved from the same
    /// `RunnerState` this file switches on. Three cases and no error: `--error`
    /// beside `--proof` reads as a second red moment.
    static func chipTone(for tone: StatusSnapshot.RunnerOption.Tone) -> Chip.Tone {
        switch tone {
        case .ok: return .ok
        case .warning: return .warning
        case .neutral: return .neutral
        }
    }
}
