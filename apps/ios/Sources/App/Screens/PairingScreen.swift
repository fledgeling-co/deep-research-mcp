import SwiftUI
import DossierKit

/// Pair a Mac. Free, for ever, and the screen says so rather than burying it.
///
/// Two directions, both real endpoints: the code this phone issues (which a Mac
/// scans or types) and the code it redeems. The QR is rendered from the issued
/// `uri` rather than from the code, because the URI is what carries the
/// transport — a scanner given only nine characters cannot know whether to talk
/// to a Mac on the LAN or to the cloud.
struct PairingScreen: View {
    @Environment(\.theme) private var theme
    @ObservedObject var store: AppStore

    @State private var issued: WireIssuedCode?
    @State private var typed = ""
    @State private var name = UIDevice.current.name
    @State private var refusal: String?
    @State private var now = Date()

    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        Screen(.pairing, eyebrow: "Free · no account needed") {
            Text("Point this at the code on your Mac, or type it in.")
                .font(theme.chromeSmall).foregroundStyle(theme.inkMuted)

            if let issued {
                QRCode(text: issued.uri)
                    .frame(width: 160, height: 160)
                    .frame(maxWidth: .infinity)
                    .overlay(
                        RoundedRectangle(cornerRadius: Radius.menu)
                            .strokeBorder(theme.ruleStrong, lineWidth: 1)
                    )

                Text(PairingCode.format(issued.code))
                    .font(theme.font(.numeric, size: TypeScale.pairingCode, weight: .bold))
                    .tracking(TypeScale.pairingCodeTracking * TypeScale.pairingCode)
                    .foregroundStyle(theme.ink)
                    .frame(maxWidth: .infinity)
                    .accessibilityLabel("Pairing code, \(issued.code.map(String.init).joined(separator: " "))")

                // An expiry that is not counting down is a claim nobody can act
                // on. `PairingPolicy.codeTTL` is five minutes and the mock shows
                // the clock, so the clock is real.
                Text(expiry(issued))
                    .font(theme.monoLabel).foregroundStyle(theme.inkFaint)
                    .frame(maxWidth: .infinity)
                    .monospacedDigit()
            }

            // The accessible name is on the CONTROL, not only in the placeholder.
            // A placeholder is what a system falls back to when nothing better
            // exists, and it vanishes the moment somebody types.
            TextField("Or enter the code", text: $typed)
                .font(theme.font(.numeric, size: TypeScale.emphasis))
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .multilineTextAlignment(.center)
                .frame(minHeight: Layout.minimumTarget)
                .padding(.horizontal, Spacing.sm)
                .overlay(
                    RoundedRectangle(cornerRadius: Radius.control)
                        .strokeBorder(theme.ruleStrong, lineWidth: 1)
                )
                .accessibilityLabel("Pairing code")

            if let refusal {
                Notice(chip: "Not paired", title: "That code was refused",
                       detail: refusal, tone: .error)
            }

            ActionButton("Pair", style: .primary) { Task { await pair() } }
                .disabled(!PairingCode.isWellFormed(PairingCode.normalise(typed)))

            Text("Pairing to your own Mac is free, for ever. A subscription only buys cloud runs.")
                .font(theme.chromeSmall).foregroundStyle(theme.inkFaint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .onReceive(tick) { now = $0 }
        .task { issued = try? await store.api.issuePairingCode() }
    }

    private func expiry(_ code: WireIssuedCode) -> String {
        let remaining = Double(code.expiresAt) / 1000 - now.timeIntervalSince1970
        guard remaining > 0 else { return "Expired — pull to get a new one" }
        return "Expires in \(Elapsed.format(remaining))"
    }

    private func pair() async {
        refusal = await store.pair(code: typed, name: name)
    }
}

/// A QR code, drawn from CoreImage.
///
/// No camera and no scanning: `NSCameraUsageDescription` plus an
/// `AVCaptureSession` would ship a privacy string and a capture path that no
/// simulator gate can exercise, and the mock's own instruction — "or type it
/// in" — is the path that works without one.
struct QRCode: View {
    @Environment(\.theme) private var theme
    let text: String

    var body: some View {
        if let image = Self.render(text) {
            Image(uiImage: image)
                .interpolation(.none)
                .resizable()
                .scaledToFit()
                .accessibilityHidden(true)
        } else {
            // Never a blank square: a QR that failed to render is a screen with
            // no way forward unless it says so.
            Text("Type the code instead")
                .font(theme.monoLabel).foregroundStyle(theme.inkFaint)
        }
    }

    static func render(_ text: String) -> UIImage? {
        guard let data = text.data(using: .utf8),
              let filter = CIFilter(name: "CIQRCodeGenerator")
        else { return nil }
        filter.setValue(data, forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        let context = CIContext()
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}

/// The subscription, and the free path kept on screen beside it.
///
/// **Only `.offer` carries plans.** A fleet that is already entitled reaches
/// this screen and finds no price list to draw, which is what "never sells the
/// same entitlement twice" means once the button is gone: the server computes
/// the offer, and the shape of the value is what enforces it here. The purchase
/// endpoint returns that same view, so a successful purchase removes the button
/// by the same mechanism that was already keeping it away from web subscribers.
///
/// The purchase states are the mock's five frames, and they are mutually
/// exclusive, so the one filled proof-red survives: the purchase button is the
/// only one, under three labels — offering, working, retrying.
struct PaywallScreen: View {
    @Environment(\.theme) private var theme
    @ObservedObject var store: AppStore

    /// The plan the button buys. First in the server's list until tapped —
    /// the mock marks it selected with an ink border.
    @State private var selected: PlanId?

    var body: some View {
        Screen(.paywall, eyebrow: "Or keep using your own Macs, free",
               refresh: { await store.refreshEntitlement() }) {
            switch store.entitlement {
            case .idle, .loading:
                LoadableState(isLoading: true, error: nil)
            case let .failed(error):
                LoadableState(isLoading: false, error: error)
            case let .loaded(view), let .offline(.some(view)):
                offer(view)
            case .offline(nil):
                LoadableState(isLoading: false, error: .offline)
            }
        }
        .task {
            await store.refreshEntitlement()
            // Before the paywall is usable, drain anything Apple is still
            // redelivering. This is the recovery path for a purchase that was
            // taken and never granted — the app having been killed, or the
            // network having died, are the same situation from here.
            await store.drainUnfinished()
        }
    }

    @ViewBuilder
    private func offer(_ view: WireEntitlementView) -> some View {
        switch view.offer {
        case let .offer(plans, freeTierNote):
            switch store.purchaseState {
            case .deferred:
                deferred
            case .confirming:
                confirming
            case .unconfirmed:
                unconfirmed
            case .heldElsewhere:
                heldElsewhere
            case .idle, .inFlight:
                plansAndButton(plans, freeTierNote)
            }

        case let .entitled(note, _), let .manageElsewhere(note, _):
            Chip(view.chip.text, tone: view.chip.tone == "ok" ? .ok : nil)
            Text(note)
                .font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: - The offer

    @ViewBuilder
    private func plansAndButton(_ plans: [WirePlanOffer], _ freeTierNote: String) -> some View {
        let inFlight = { if case .inFlight = store.purchaseState { return true }; return false }()
        let chosen = selected ?? plans.first?.planId

        Text("Your Macs are asleep. Cloud runs happen on our machines with our provider accounts.")
            .font(theme.chromeSmall).foregroundStyle(theme.inkMuted)
            .fixedSize(horizontal: false, vertical: true)

        ForEach(plans) { plan in
            Card {
                HStack {
                    Text(plan.label).font(theme.chromeEmphasis).foregroundStyle(theme.ink)
                    Spacer()
                    Text(plan.price).font(theme.mono).foregroundStyle(theme.ink)
                }
                if !plan.crossPlatformNote.isEmpty {
                    Text(plan.crossPlatformNote)
                        .font(theme.monoLabel).foregroundStyle(theme.inkFaint)
                }
            }
            // The mock marks the chosen plan with an ink border. Drawn as an
            // overlay rather than by teaching `Card` about selection: it is one
            // screen's idea, and the shared primitive has no business knowing it.
            .overlay(
                RoundedRectangle(cornerRadius: Radius.card)
                    .strokeBorder(plan.planId == chosen ? theme.ink : .clear, lineWidth: 1)
            )
            // The unchosen plans dim while a purchase runs rather than
            // disappearing: a purchase in flight has not decided anything yet.
            .opacity(inFlight && plan.planId != chosen ? 0.5 : 1)
            .onTapGesture { if !inFlight { selected = plan.planId } }
            .accessibilityAddTraits(plan.planId == chosen ? [.isSelected] : [])
        }

        // The one filled red on this viewport.
        ActionButton(store.purchaseState.proofLabel, style: .proof) {
            guard let chosen else { return }
            Task { await store.subscribe(chosen) }
        }
        .disabled(inFlight || chosen == nil)
        .padding(.top, Spacing.xxs)

        // A ghost, not a second red. An App Store reviewer looks for it, and it
        // is not what this screen is asking anyone to do.
        ActionButton("Restore purchases", style: .ghost) {
            Task { await store.restorePurchases() }
        }
        ActionButton("Use my own endpoint instead", style: .ghost) {}

        Text(freeTierNote)
            .font(theme.chromeSmall).foregroundStyle(theme.inkFaint)
            .fixedSize(horizontal: false, vertical: true)
    }

    // MARK: - The four states a purchase can be in

    /// Ask to Buy. **Warn, never error** — nothing has been charged and nothing
    /// has failed. The purchase button is gone rather than disabled, because the
    /// request has already been made and a second tap is a second request.
    @ViewBuilder
    private var deferred: some View {
        Notice(
            chip: "Waiting for approval",
            title: "Apple has asked for approval",
            detail: "Nothing has been charged. Your subscription starts by itself the moment it "
                + "is approved — you don't need to keep this screen open.",
            tone: .warning
        )
        ActionButton("Use my own endpoint instead", style: .ghost) {}
    }

    /// Money taken at Apple, grant not confirmed here, still trying. `--info`
    /// because this is provenance about where the purchase actually is.
    @ViewBuilder
    private var confirming: some View {
        Notice(
            chip: "Finishing up",
            title: "Your purchase went through",
            detail: "Apple has it. We're still confirming it here. This finishes on its own — "
                + "including if you close the app or lose signal — and you are never charged twice.",
            tone: .info
        )
    }

    /// The same situation, having stopped retrying. The wash carries the error
    /// and the fill is spent on the way out of it: an `--error` FILL beside
    /// `--proof` reads as a second red.
    @ViewBuilder
    private var unconfirmed: some View {
        Notice(
            chip: "Not confirmed yet",
            title: "We couldn't reach Dossier",
            detail: "Apple has your purchase and is holding it. It will be applied automatically "
                + "once we can confirm it. Nothing is charged twice, and nothing is lost by waiting.",
            tone: .error
        )
        // Retry re-submits the transaction Apple is still holding. It does not
        // start a second purchase — there is nothing to buy again.
        ActionButton(store.purchaseState.proofLabel, style: .proof) {
            Task { await store.drainUnfinished() }
        }
        ActionButton("Use my own endpoint instead", style: .ghost) {}
    }

    /// The refusal the server names rather than returns as a null, so this can
    /// be a sentence instead of a dead end.
    @ViewBuilder
    private var heldElsewhere: some View {
        Notice(
            chip: "Already in use",
            title: "This subscription belongs to another set of devices",
            detail: "You have not been charged again. Sign in with the account that owns it and "
                + "it moves here — one subscription, wherever you use it.",
            tone: .warning
        )
        ActionButton("Use my own endpoint instead", style: .ghost) {}
    }
}
