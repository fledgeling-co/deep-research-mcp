import XCTest
@testable import AppCore
@testable import DossierRunLifecycle

/// What a pairing request may carry, and what it must not.
///
/// The routing itself is asserted in `IntentRouterTests`, beside the totality test the
/// new kind had to be decided about in. What is here is the part that is really about
/// the credential: an intent file is plain JSON in a directory the writer polls, and
/// `IntentRouter.Outcome` reaches `RunHost.TickReport`, which is a diagnostic.
final class PairingIntentTests: XCTestCase {

    // MARK: - The payload, and what cannot be in it

    func testThePairingIntentCarriesAnEmptyPayload() {
        XCTAssertTrue(Intent(createdAt: 0, kind: .pairThisMac).payload.isEmpty,
                      "everything the two requests need is state the host already holds")
    }

    /// `VaultDepositTests.testTheCompletePayloadVocabularyCarriesNoSecret` pins the
    /// complete list of payload keys. This feature deliberately adds **none**, so that
    /// test stays true unchanged — the absence is the enforcement, exactly as it is for
    /// a provider key.
    func testPairingAddedNoPayloadKey() throws {
        let intent = Intent(createdAt: 0, kind: .pairThisMac)
        let text = String(data: try JSONEncoder().encode(intent), encoding: .utf8) ?? ""
        XCTAssertTrue(text.contains("pairThisMac"))
        XCTAssertTrue(text.contains("\"payload\":{}"),
                      "a payload key added here later would have to justify itself against this")
    }

    func testTheWrittenIntentFileCarriesNoCredential() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let paths = ShellPaths(root: root)

        _ = try IntentWriter(paths: paths).record(.pairThisMac)

        let files = try FileManager.default.contentsOfDirectory(
            at: paths.intentsDirectory, includingPropertiesForKeys: nil
        )
        let contents = try files.map { try String(contentsOf: $0, encoding: .utf8) }.joined()
        XCTAssertTrue(contents.contains("pairThisMac"))
        XCTAssertFalse(contents.lowercased().contains("cred"),
                       "a secret in an intent file is a secret on disk in the clear")
    }

    // MARK: - The diagnostic surface

    func testNoPairingOutcomeCanCarryACredential() {
        let outcomes: [IntentRouter.Outcome] = [
            .pairingStarted,
            .alreadyPaired,
            .alreadyPairing,
            .refusedPairing("That code expired at 14:26"),
            .ownedElsewhere(.pairThisMac),
        ]
        for outcome in outcomes {
            XCTAssertFalse(String(describing: outcome).contains("cred_"),
                           "\(outcome) reaches RunHost.TickReport; a credential-carrying case would leak by construction")
        }
    }

    func testABadEndpointIsRefusedWithoutEchoingWhatWasTyped() {
        let coordinator = PairingCoordinator(
            transport: RecordingPairingTransport(),
            credential: .stub(nil),
            state: PairingState(),
            endpoint: { "javascript:alert(1)" },
            installationId: { "install-abcdefgh" },
            machineName: { "Studio Mac" }
        )
        guard case let .refused(sentence) = coordinator.start() else {
            return XCTFail("expected a refusal")
        }
        XCTAssertFalse(sentence.isEmpty)
        XCTAssertFalse(sentence.contains("javascript:"),
                       "the sentence is rendered — echoing the typed value back is a small reflection for no benefit")
    }
}
