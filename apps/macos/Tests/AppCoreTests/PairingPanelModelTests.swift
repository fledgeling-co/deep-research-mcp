import XCTest
@testable import AppCore

/// The five states the mock draws, and the design rules each one is gated on.
final class PairingPanelModelTests: XCTestCase {

    // MARK: - The five frames

    func testUnpairedOffersExactlyOneAction() {
        let model = PairingPanelModel.resolve(hasCredential: false, phase: .idle, fleetId: nil)
        XCTAssertEqual(model.state, .unpaired)
        XCTAssertNil(model.notice)
        XCTAssertTrue(model.offersPairing)
        XCTAssertTrue(model.pairingIsEnabled)
    }

    func testInFlightKeepsTheControlVisibleAndDisabled() {
        let model = PairingPanelModel.resolve(
            hasCredential: false, phase: .pairing(.issuing), fleetId: nil
        )
        XCTAssertTrue(model.offersPairing, "the control that was there a moment ago does not move")
        XCTAssertFalse(model.pairingIsEnabled)
        XCTAssertNil(model.notice)
    }

    func testPairedDrawsNoActionBecauseThereIsNothingToPress() {
        let model = PairingPanelModel.resolve(
            hasCredential: true, phase: .idle, fleetId: "flt_8Q2W6NKD"
        )
        XCTAssertEqual(model.state, .paired(fleetId: "flt_8Q2W6NKD"))
        XCTAssertFalse(model.offersPairing)
        XCTAssertNil(model.notice)
    }

    func testARefusalOnAnUnpairedMacIsAnErrorAndStaysActionable() {
        let model = PairingPanelModel.resolve(
            hasCredential: false,
            phase: .refused("This Mac could not reach the fleet."),
            fleetId: nil
        )
        XCTAssertEqual(model.state, .unpaired)
        XCTAssertEqual(model.notice?.wash, .error)
        XCTAssertTrue(model.pairingIsEnabled, "nothing was stored, so pressing again starts cleanly")
    }

    func testARefusalOnAPairedMacIsAWarningAndTheControlIsDisabledWithItsReason() {
        let model = PairingPanelModel.resolve(
            hasCredential: true,
            phase: .refused(PairingPanelModel.alreadyPairedReason),
            fleetId: "flt_8Q2W6NKD"
        )
        XCTAssertEqual(model.state, .paired(fleetId: "flt_8Q2W6NKD"))
        XCTAssertEqual(model.notice?.wash, .warning,
                       "nothing went wrong — the machine is in the state the person wanted, just not the one they pressed for")
        XCTAssertTrue(model.offersPairing, "visible...")
        XCTAssertFalse(model.pairingIsEnabled, "...and disabled")
        XCTAssertFalse(model.notice?.sentence.isEmpty ?? true, "...with its reason stated")
    }

    // MARK: - The guard the panel must not disagree with

    func testARejectedCredentialStillReadsAsPaired() {
        // `hasCredential` is the stored bytes. A Mac whose credential the fleet is
        // refusing still BELONGS to that fleet, and offering to pair a fresh one would
        // be offering to abandon it.
        let model = PairingPanelModel.resolve(hasCredential: true, phase: .idle, fleetId: nil)
        XCTAssertFalse(model.offersPairing)
        guard case .paired = model.state else { return XCTFail("expected paired") }
    }

    func testAPairedMacIsNeverOfferedAnEnabledPairControlInAnyPhase() {
        let phases: [PairingPhase] = [
            .idle,
            .refused("anything at all"),
            .pairing(.requested),
            .pairing(.issuing),
            .pairing(.redeeming(issuedAt: 1)),
        ]
        for phase in phases {
            let model = PairingPanelModel.resolve(hasCredential: true, phase: phase, fleetId: nil)
            XCTAssertFalse(model.pairingIsEnabled,
                           "\(phase): an enabled control here is one press away from abandoning a fleet")
        }
    }

    // MARK: - Design rules

    func testNoStepLineClaimsAPercentageOrAFraction() {
        let steps: [PairingStep] = [.requested, .issuing, .redeeming(issuedAt: 1_754_000_000_000)]
        for step in steps {
            let line = PairingPanelModel.line(for: step)
            XCTAssertFalse(line.contains("%"), "\(line) — two HTTP requests have no honest fraction")
            XCTAssertFalse(line.contains("/"), "\(line) — nor a step count dressed as one")
            XCTAssertFalse(line.isEmpty)
        }
    }

    func testEveryStepReadsDifferentlySoTheLineSaysWhatIsOutstanding() {
        let lines = [PairingStep.requested, .issuing, .redeeming(issuedAt: 1)]
            .map(PairingPanelModel.line(for:))
        XCTAssertEqual(Set(lines).count, 3,
                       "the step is named rather than counted, so a person knows which request is running")
    }

    func testARedemptionWithNoUsableTimestampStillReads() {
        XCTAssertFalse(PairingPanelModel.line(for: .redeeming(issuedAt: 0)).contains("1970"),
                       "an absent timestamp must not render as the epoch")
    }

    func testTheFleetIdIsOptionalBecauseARelaunchDoesNotKnowIt() {
        let model = PairingPanelModel.resolve(hasCredential: true, phase: .idle, fleetId: nil)
        XCTAssertEqual(model.state, .paired(fleetId: nil),
                       "the fleet id is not persisted beside the credential — a second claim about which fleet this Mac is in could disagree with the first")
    }

    // MARK: - The credential is nowhere in this type

    func testNoResolvedModelCanRenderACredential() {
        let sentinel = "cred_SENTINEL_a1b2c3"
        let models = [
            PairingPanelModel.resolve(hasCredential: false, phase: .idle, fleetId: nil),
            PairingPanelModel.resolve(hasCredential: true, phase: .idle, fleetId: sentinel),
            PairingPanelModel.resolve(hasCredential: true, phase: .idle, fleetId: nil),
            PairingPanelModel.resolve(hasCredential: false, phase: .pairing(.issuing), fleetId: nil),
            PairingPanelModel.resolve(hasCredential: false, phase: .refused("nope"), fleetId: nil),
            PairingPanelModel.resolve(hasCredential: true, phase: .refused("nope"), fleetId: nil),
        ]
        // The one model deliberately fed the sentinel AS a fleet id proves the sweep
        // can see a value in this position at all — without it, "no credential found"
        // would be true of a probe that looks nowhere.
        let rendered = models.map { String(describing: $0) }
        XCTAssertEqual(rendered.filter { $0.contains(sentinel) }.count, 1,
                       "the negative control must show up exactly once, and only where it was planted")
    }

    // MARK: - A6 · unpair is offered on stored bytes, which is what makes the pair coherent

    func testUnpairIsOfferedExactlyWhenBytesAreStored() {
        let unpaired = PairingPanelModel.resolve(hasCredential: false, phase: .idle, fleetId: nil)
        XCTAssertFalse(unpaired.offersUnpair, "there is no fleet to leave")
        XCTAssertTrue(unpaired.pairingIsEnabled)

        let paired = PairingPanelModel.resolve(hasCredential: true, phase: .idle, fleetId: "flt_8Q2W6NKD")
        XCTAssertTrue(paired.offersUnpair)
        XCTAssertFalse(paired.offersPairing, "a settled paired Mac draws no pair control")
    }

    /// The asymmetry, and it is the whole argument for one predicate driving both.
    ///
    /// A rejection is a latch that clears on relaunch and a revoked credential is
    /// byte-identical to a live one, so pairing here would start a second fleet on
    /// the strength of a 401 that may resolve itself. Leaving is a person's own
    /// decision and is safe either way.
    func testARejectedCredentialRefusesPairingAndStillOffersUnpair() {
        let model = PairingPanelModel.resolve(
            hasCredential: true,
            phase: .refused(PairingPanelModel.alreadyPairedReason),
            fleetId: nil
        )

        XCTAssertFalse(model.pairingIsEnabled, "pairing on a rejection would abandon the fleet")
        XCTAssertTrue(model.offersUnpair, "…and refusing to unpair as well would leave no exit at all")
        XCTAssertEqual(model.notice?.wash, .warning)
    }

    /// Nothing is stored until the redemption answers, so a pairing in flight has no
    /// fleet to leave and must not offer to leave one.
    func testAPairingInFlightOffersNoUnpair() {
        let model = PairingPanelModel.resolve(hasCredential: false, phase: .pairing(.issuing), fleetId: nil)
        XCTAssertFalse(model.offersUnpair)
    }

    /// The sentence beside the control names what stops, so the consequence is
    /// readable before the sheet opens rather than only inside it.
    func testTheUnpairReasonNamesWhatStops() {
        for fragment in ["progress reporting", "agent mode", "cloud key deposits"] {
            XCTAssertTrue(
                PairingPanelModel.unpairReason.contains(fragment),
                "the control's own sentence must name \(fragment)"
            )
        }
    }
}
