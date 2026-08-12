import Foundation

/// What the Fleet section's pairing panel says, given what this Mac can prove about
/// itself and how far a pairing has got.
///
/// The five states `design/mocks/html/dossier-pairing-mock.html` §3 draws, decided
/// here rather than in the view — the same arrangement `AccountRowModel` uses, and for
/// the same reason: the judgement stays testable and off a string comparison.
///
/// **Nothing in this type can carry a credential.** The fleet id is shown because it
/// names *which* fleet this Mac joined and a person may need to read it aloud; the
/// credential is what proves the Mac is in it, and a proof you can read off a screen is
/// a proof somebody can photograph.
public struct PairingPanelModel: Equatable, Sendable {

    public enum State: Equatable, Sendable {
        /// No credential, nothing in flight. The mock's first frame.
        case unpaired
        /// Two requests are outstanding. The step is named rather than counted —
        /// there is no honest percentage for two HTTP calls, and DESIGN.md §5 forbids
        /// inventing one.
        case pairing(step: String)
        /// A credential is stored. The fleet id is known only when *this launch* did
        /// the pairing; see `PairingState.lastFleetId`.
        case paired(fleetId: String?)
    }

    /// A sentence to show beside the panel, and how loudly.
    public struct Notice: Equatable, Sendable {
        public let sentence: String
        public let wash: SemanticWash

        public init(sentence: String, wash: SemanticWash) {
            self.sentence = sentence
            self.wash = wash
        }
    }

    public let state: State
    public let notice: Notice?
    /// Whether the pair control is drawn at all.
    public let offersPairing: Bool
    /// Whether it can be pressed. **A disabled control is still drawn, with its reason
    /// in `notice`** — DESIGN.md §7's runner-picker rule applied to an action, because
    /// the reason is the actionable part and a control that goes quiet without saying
    /// why is the failure this state exists to avoid.
    public let pairingIsEnabled: Bool
    /// Whether the unpair control is drawn.
    ///
    /// **The same stored-bytes predicate that refuses pairing offers unpairing**, so the
    /// two controls cannot disagree about whether this Mac is in a fleet. The asymmetry
    /// that falls out of it is the point: on a *rejected* credential this is true while
    /// `pairingIsEnabled` is false. Pairing on the strength of a 401 that may clear by
    /// itself would start a second fleet and abandon the first; leaving is a person's own
    /// decision and is safe whether the credential was revoked or refused for a bad
    /// minute.
    ///
    /// There is no disabled state for it. Unpair is either available or the Mac is not in
    /// a fleet, in which case there is nothing to say about it.
    public let offersUnpair: Bool

    public static let unpairTitle = "Unpair this Mac"

    /// The sentence beside the control, so the consequence is readable *before* the
    /// sheet rather than only inside it.
    public static let unpairReason =
        "Leaving the fleet stops progress reporting, agent mode and cloud key deposits on this machine."

    public static let actionTitle = "Pair this Mac"

    /// Why a paired Mac is refused rather than warned-and-allowed.
    ///
    /// Issuing a code with no credential **creates a new fleet**, so a second pairing
    /// would leave the first behind — with its reports, its budgets and every phone on
    /// it — and nothing client-side can undo that.
    public static let alreadyPairedReason =
        "This Mac is already in a fleet. Pairing again would create a second one and leave this fleet — with its reports, its budgets and every phone paired to it — behind. Unpair this Mac first if you mean to move it."

    public init(
        state: State,
        notice: Notice? = nil,
        offersPairing: Bool,
        pairingIsEnabled: Bool,
        offersUnpair: Bool = false
    ) {
        self.state = state
        self.notice = notice
        self.offersPairing = offersPairing
        self.pairingIsEnabled = pairingIsEnabled
        self.offersUnpair = offersUnpair
    }

    /// The whole state machine, in one place.
    ///
    /// `hasCredential` is the **stored bytes**, not `DeviceCredentialState` — the same
    /// distinction the pairing guard makes, so the panel and the guard cannot disagree
    /// about whether this Mac is paired. A rejected credential is still a credential:
    /// the Mac belongs to a fleet that is refusing it, and offering to pair a fresh one
    /// would offer to abandon that fleet.
    public static func resolve(
        hasCredential: Bool,
        phase: PairingPhase,
        fleetId: String?
    ) -> PairingPanelModel {
        switch phase {
        case let .pairing(step):
            return PairingPanelModel(
                state: .pairing(step: line(for: step)),
                notice: nil,
                offersPairing: true,
                pairingIsEnabled: false,
                offersUnpair: hasCredential
            )

        case let .refused(sentence):
            // A refusal on a Mac that IS paired is the already-paired case: a warning,
            // because nothing went wrong — the machine is in the state the person
            // wanted, just not the one they pressed for.
            if hasCredential {
                return PairingPanelModel(
                    state: .paired(fleetId: fleetId),
                    notice: Notice(sentence: sentence, wash: .warning),
                    offersPairing: true,
                    pairingIsEnabled: false,
                    offersUnpair: true
                )
            }
            return PairingPanelModel(
                state: .unpaired,
                notice: Notice(sentence: sentence, wash: .error),
                offersPairing: true,
                pairingIsEnabled: true,
                offersUnpair: false
            )

        case .idle:
            guard hasCredential else {
                return PairingPanelModel(
                    state: .unpaired, notice: nil,
                    offersPairing: true, pairingIsEnabled: true,
                    offersUnpair: false
                )
            }
            // Paired and settled: there is nothing to pair, so no pair control is
            // drawn — but there is now something to leave, and this is the state a
            // person leaves from.
            return PairingPanelModel(
                state: .paired(fleetId: fleetId), notice: nil,
                offersPairing: false, pairingIsEnabled: false,
                offersUnpair: true
            )
        }
    }

    /// One mono line per step, written here so the host and the panel cannot drift.
    /// It states which request is outstanding, because a person reading it wants to
    /// know what is happening rather than how far along a bar is.
    static func line(for step: PairingStep) -> String {
        switch step {
        case .requested:
            return "asking this Mac's fleet host to begin"
        case .issuing:
            return "creating your fleet"
        case let .redeeming(issuedAt):
            guard issuedAt > 0 else { return "code issued · redeeming it now" }
            return "code issued \(clock(issuedAt)) · redeeming it now"
        }
    }

    /// `HH:mm:ss` from the wire's epoch milliseconds, matching the mock's own line.
    static func clock(_ epochMilliseconds: Int) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm:ss"
        return formatter.string(from: Date(timeIntervalSince1970: Double(epochMilliseconds) / 1000))
    }
}
