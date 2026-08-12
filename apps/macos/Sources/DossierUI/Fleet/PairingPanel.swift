import SwiftUI
import AppCore

/// The Fleet section's pairing panel: this Mac joining a fleet it can authenticate to.
///
/// Built to `design/mocks/html/dossier-pairing-mock.html` §3, whose five frames are
/// resolved into four fields by `PairingPanelModel` — the decision lives in `AppCore`
/// so it is tested without SwiftUI, exactly as `AccountRowModel` is.
///
/// ### Three design rules this panel is gated on
///
/// **One filled proof-red per viewport, and this panel spends it only when unpaired.**
/// The pair action is the section's single red fill in that state; every other state
/// draws a ghost. A refusal in particular has no red fill — `--error` beside a
/// proof-red button reads as a second red moment, which is the call the dispatch
/// refusal already makes.
///
/// **No percentage and no bar while pairing.** Two HTTP requests have no honest
/// fraction, and DESIGN.md §5 forbids inventing one, so progress is a pulsing dot and
/// one mono line naming the request that is outstanding.
///
/// **The credential is not on this screen in any state.** The fleet id is drawn
/// because it names which fleet this Mac joined; the credential is what proves it is
/// in that fleet, and a proof you can read off a screen is a proof somebody can
/// photograph. There is no field here it could occupy.
public struct PairingPanel: View {
    @Environment(\.theme) private var theme

    private let model: PairingPanelModel
    private let machineName: String
    private let onPair: () -> Void

    public init(
        model: PairingPanelModel,
        machineName: String,
        onPair: @escaping () -> Void
    ) {
        self.model = model
        self.machineName = machineName
        self.onPair = onPair
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            switch model.state {
            case .unpaired:  unpaired
            case let .pairing(step): pairing(step)
            case let .paired(fleetId): paired(fleetId)
            }

            if let notice = model.notice {
                ShellNotice(notice.sentence, wash: notice.wash)
            }

            if model.offersPairing {
                ShellButton(
                    PairingPanelModel.actionTitle,
                    // The red fill is spent only where the action can actually be
                    // taken. A disabled proof fill would spend the viewport's one red
                    // moment on a control nobody can press.
                    style: model.pairingIsEnabled ? .proof : .ghost,
                    action: onPair
                )
                .disabled(!model.pairingIsEnabled)
                .frame(maxWidth: 240, alignment: .leading)
            }
        }
    }

    // MARK: - The three shapes

    private var unpaired: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Lab("This Mac isn't paired yet")
            Text("Pairing creates your fleet on this machine. It is free, needs no account, and nothing is sent anywhere but your own endpoint. Your phone joins the same fleet afterwards, with a code from here.")
                .font(theme.chrome)
                .foregroundStyle(theme.inkMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func pairing(_ step: String) -> some View {
        HStack(spacing: Spacing.xs) {
            StatusDot(.live)
            VStack(alignment: .leading, spacing: 2) {
                Lab("Pairing this Mac")
                Text(step)
                    .font(theme.monoSmall)
                    .foregroundStyle(theme.inkSecondary)
            }
        }
    }

    private func paired(_ fleetId: String?) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            HStack(spacing: Spacing.xs) {
                StatusDot(.ok)
                VStack(alignment: .leading, spacing: 2) {
                    Text(machineName)
                        .font(theme.chromeEmphasis)
                        .foregroundStyle(theme.ink)
                    Text("this machine · paired")
                        .font(theme.monoSmall)
                        .foregroundStyle(theme.inkFaint)
                }
            }
            // Only when this launch did the pairing. After a relaunch the Mac is still
            // paired and the fleet id is simply not known here — reading it back is
            // the fleet read, which is `DOS-pairing`'s.
            if let fleetId {
                Text("Fleet \(fleetId) · created on this Mac")
                    .font(theme.monoSmall)
                    .foregroundStyle(theme.inkFaint)
            }
        }
    }
}
