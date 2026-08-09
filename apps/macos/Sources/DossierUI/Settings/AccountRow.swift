import SwiftUI
import AppCore
import DossierKit

/// What these machines belong to, said out loud.
///
/// The Cloud sync row directly above says keys and budgets "sync to **your
/// account**". `DOS-fleet-account-link` §8 identified that as a claim about a
/// fleet that may have no account, decided the three states, and deferred the
/// row because it needed a networking path. This row does not need one: the
/// state arrives on the status file the shell already reads, and the only
/// control records an intent.
///
/// **The Mac cannot attach a fleet and this row does not pretend to.** It holds a
/// device credential and has no account session, so attaching happens on the web
/// and this records that somebody asked to go there — `seePlans`'s shape exactly.
///
/// Accent budget: nothing here is filled red. The Settings viewport's controls
/// are ghost throughout, and an account that is not attached is a fact rather
/// than a fault.
public struct AccountRow: View {
    @Environment(\.theme) private var theme

    private let model: AccountRowModel
    private let onAttach: () -> Void

    public init(state: FleetLinkState?, onAttach: @escaping () -> Void) {
        self.model = AccountRowModel.resolve(state)
        self.onAttach = onAttach
    }

    public var body: some View {
        HStack(alignment: .top, spacing: Spacing.sm) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Account")
                    .font(theme.chromeEmphasis)
                    .foregroundStyle(theme.ink)
                Text(model.detail)
                    .font(theme.chrome)
                    .foregroundStyle(theme.inkMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: Spacing.md)

            Chip(model.title, tone: chipTone)

            if model.offersAttach {
                // Ghost, not primary: this leaves the app. A filled control here
                // would read as the row's own action.
                ShellButton("Attach on the web…", style: .ghost, action: onAttach)
                    .fixedSize()
            }
        }
        .padding(.vertical, 11)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Account")
    }

    /// The tone is `AccountRowModel`'s judgement, not this view's — see its
    /// `wash`, and `AccountRowTests` for why `ownedElsewhere` is not an error.
    private var chipTone: Chip.Tone {
        switch model.wash {
        case .none: .neutral
        case .ok: .ok
        case .warning: .warning
        case .error: .error
        case .info: .info
        }
    }
}
