import SwiftUI
import AppCore

/// The mock's `#blocked` card.
///
/// **It has no access to a run's lines and takes no header.** That is the point
/// rather than an omission: DESIGN.md reserves the dark terminal block for a run
/// that is actually executing, and a refusal is not a run. `RunTerminalBlock`
/// already guards itself by requiring a whole `StatusSnapshot.Run`; this type
/// guards the other direction by holding nothing a block could be built from.
///
/// Every control is ghost or text, and the card spends **no** filled proof-red —
/// it is an `--error` border and wash with a labelled chip. A filled `--proof`
/// beside that wash would ask the reader to rank two reds, and the one that
/// matters would lose. `RefusalCardModel.accentBudget` says so as a value.
public struct RefusalCard: View {
    @Environment(\.theme) private var theme

    private let model: RefusalCardModel
    private let onWayOut: (RefusalCardModel.WayOut) -> Void

    public init(
        model: RefusalCardModel,
        onWayOut: @escaping (RefusalCardModel.WayOut) -> Void = { _ in }
    ) {
        self.model = model
        self.onWayOut = onWayOut
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Chip(model.chipTitle, tone: .error)

            Text(model.headline)
                .font(theme.chromeEmphasis)
                .foregroundStyle(theme.ink(on: .error))
                .fixedSize(horizontal: false, vertical: true)

            Text(model.detail)
                .font(theme.chrome)
                // On a wash, the matching ink. `--ink-secondary` fails AA on
                // `--error-wash`, which is the measurement `KeysBudgetsView`
                // already acts on for its breached card.
                .foregroundStyle(theme.ink(on: .error))
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: Spacing.xs) {
                ForEach(model.waysOut) { way in
                    ShellButton(way.title, style: way.isTertiary ? .text : .ghost) {
                        onWayOut(way)
                    }
                }
            }
            .padding(.top, Spacing.xxs)
        }
        .padding(Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.wash(.error))
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .strokeBorder(theme.semantic(.error), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(model.accessibilityLabel)
    }
}

/// A run that was refused before it spent anything.
///
/// Separate from `RunStoppedView` because the mock draws them separately and for
/// opposite reasons: that one carries a terminal block and a committed cost,
/// because something ran and something was charged. This one carries neither,
/// because nothing did.
public struct RunRefusedView: View {
    @Environment(\.theme) private var theme

    private let run: StatusSnapshot.Run
    private let refusal: RunRefusal
    private let onWayOut: (RefusalCardModel.WayOut) -> Void

    /// Failable on purpose. A view for a refused run cannot be constructed for a
    /// run that carries no refusal, so "the blocked card is only ever drawn for a
    /// refused run" is a property of the initialiser rather than a rule a caller
    /// has to keep.
    public init?(
        run: StatusSnapshot.Run,
        onWayOut: @escaping (RefusalCardModel.WayOut) -> Void = { _ in }
    ) {
        guard let refusal = run.refusal else { return nil }
        self.run = run
        self.refusal = refusal
        self.onWayOut = onWayOut
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            VStack(alignment: .leading, spacing: 2) {
                Text(run.title)
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                Text(run.runner)
                    .font(theme.monoSmall)
                    .foregroundStyle(theme.inkFaint)
            }

            RefusalCard(model: RefusalCardModel(moment: .refused, refusal: refusal),
                        onWayOut: onWayOut)
        }
        .padding(Spacing.lg)
    }
}
