import AppCore
import DossierKit
import SwiftUI

/// The Credits section — the macOS mock's `#credits`, at window scale.
///
/// The mock draws the balance card and the "Not subscribed" card side by side
/// because a mock's job is to show every state at once. **The product shows
/// one.** Offering somebody a `$0.00` balance they cannot add to is the
/// disabled control the brief forbids wearing a different hat, so which card
/// appears is decided by `CreditsModel` and this file only draws it.
///
/// **This viewport spends exactly one filled proof-red moment**, on the largest
/// top-up, and the gated card spends none — `See plans` is ink, because the
/// accent is not for an upsell. `CreditsModel.filledAccents` is what a test
/// asks; nothing else here sets an accent background.
///
/// **There is no meter and no bar.** A credit balance is not a budget: it has no
/// ceiling and no period, so a meter would be drawing a denominator that does
/// not exist. And there is no dark terminal block, no pulsing dot and no elapsed
/// time — those depict a run executing, and this is money sitting still.
public struct CreditsView: View {
    @Environment(\.theme) private var theme

    private let model: CreditsModel
    private let onTopUp: (Cents) -> Void
    private let onSeePlans: () -> Void

    public init(
        model: CreditsModel,
        onTopUp: @escaping (Cents) -> Void,
        onSeePlans: @escaping () -> Void
    ) {
        self.model = model
        self.onTopUp = onTopUp
        self.onSeePlans = onSeePlans
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.md) {
                Text(
                    "For users who would rather not manage keys at all. "
                        + "Gated to cloud subscribers."
                )
                .font(theme.chrome)
                .foregroundStyle(theme.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)

                switch model {
                case let .entitled(open): balanceCard(open)
                case let .notSubscribed(gated): gateCard(gated)
                case .unloaded: EmptyView()
                }
            }
            .padding(Spacing.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: - Entitled

    private func balanceCard(_ open: CreditsModel.Open) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Lab("Balance")

            // The largest number in the product, and exact, because it is a fact.
            Text(open.balance)
                .font(theme.font(.numeric, size: 32))
                .foregroundStyle(theme.ink)
                .padding(.top, Spacing.xxs)
                .accessibilityLabel("Credit balance \(open.balance)")

            // A band, because what a balance buys is a forecast.
            Text(open.runsEstimate)
                .font(theme.monoLabel)
                .foregroundStyle(theme.inkFaint)
                .padding(.top, 2)

            HStack(spacing: Spacing.xs) {
                ForEach(open.topUps, id: \.cents) { option in
                    ShellButton(option.label, style: option.emphasis == .primary ? .proof : .ghost) {
                        onTopUp(option.cents)
                    }
                    .fixedSize()
                }
                Spacer(minLength: 0)
            }
            .padding(.top, Spacing.md)

            Text(open.spendRule)
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, Spacing.md)
                .overlay(alignment: .top) {
                    theme.rule.frame(height: 1).offset(y: -Spacing.sm)
                }

            Text(open.termsNote)
                .font(theme.monoLabel)
                .foregroundStyle(theme.inkFaint)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, Spacing.xs)
        }
        .padding(Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.paper)
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(theme.rule, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }

    // MARK: - Not subscribed

    private func gateCard(_ gated: CreditsModel.Gated) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Lab("Not subscribed")

            // The whole of "stated, not disabled". `reason` is non-optional and
            // the wire refuses a blank one, so this line cannot be empty.
            Text(gated.reason)
                .font(theme.chrome)
                .foregroundStyle(theme.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)

            VStack(alignment: .leading, spacing: 3) {
                ForEach(gated.plans, id: \.label) { plan in
                    HStack {
                        Text(plan.label).font(theme.chrome).foregroundStyle(theme.ink)
                        Spacer(minLength: Spacing.md)
                        Text(plan.price).font(theme.monoSmall).foregroundStyle(theme.ink)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .frame(maxWidth: 260, alignment: .leading)
            .padding(.top, Spacing.xs)

            Text(gated.appleNote)
                .font(theme.monoLabel)
                .foregroundStyle(theme.inkFaint)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, Spacing.xxs)

            // Ink, not proof-red: this viewport spends no accent at all.
            ShellButton(gated.action, style: .primary, action: onSeePlans)
                .fixedSize()
                .padding(.top, Spacing.xs)
        }
        .padding(Spacing.md)
        .frame(maxWidth: 420, alignment: .leading)
        .background(theme.paperShade)
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(theme.rule, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }
}
