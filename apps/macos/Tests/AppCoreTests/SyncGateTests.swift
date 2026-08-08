import XCTest
@testable import AppCore
@testable import DossierKit

/// Acceptance A1, A2 and A5 for the Mac.
///
/// A1 — "with sync off, no key material appears in any network request" — is the
/// criterion this whole suite exists for, and it is asserted in the only way
/// that means anything: by driving the real engine through a transport that
/// records every byte it is handed, then asserting the recording is empty.
///
/// **Every clean assertion here is preceded by a negative control**, because a
/// scanner nobody has watched fail is not a check. This fleet has the scar: a
/// contrast filter excluded by name the one pair it should have failed on and
/// hid a genuine 3.95:1 defect through two sweeps.
final class SyncGateTests: XCTestCase {

    private static let GEMINI = "sk-proj-0123456789abcdef0123456789abcdef"
    private static let PPLX = "pplx-abcdef0123456789"
    private static let SALT = SyncSeal.newSalt()
    private static let PASSPHRASE = "correct horse battery staple"
    /// The shipped 600,000 costs ~0.4s per derivation; the parameter itself is
    /// asserted in `SyncSealTests`, so the suite runs a cheap one.
    private static let FAST = 1_000

    private func secrets() -> [String: String] {
        ["gemini": Self.GEMINI, "perplexity": Self.PPLX]
    }

    private func inputs() -> SyncInputs {
        SyncInputs(
            runnerDefaults: "claude/opus-5/high",
            endpointUrl: "https://app.dossier.fledgeling.app",
            appearance: "system",
            deviceName: "Loft mini",
            secrets: secrets()
        )
    }

    private func harness(enabled: Bool) -> (CloudSyncSettings, RecordingSyncTransport, SyncEngine) {
        let settings = CloudSyncSettings(store: InMemoryKeyValueStore())
        settings.isEnabled = enabled
        let transport = RecordingSyncTransport()
        let engine = SyncEngine(settings: settings, transport: transport, deviceId: "dev_aaaaaaaaaaaaaaaa")
        return (settings, transport, engine)
    }

    // MARK: - The negative controls, first

    func testTheScannerCanFail() {
        // Run before anything trusts a clean pass. A body that DOES contain a
        // key must be refused; if this ever stops failing, every assertion below
        // is worthless and this test is what says so.
        let leaky = Data("{\"key\":\"\(Self.GEMINI)\"}".utf8)
        let result = SyncGate.inspect(
            body: leaky, secrets: secrets(), syncEnabled: true, disclosureConfirmed: true
        )
        XCTAssertEqual(result, .failure(.plaintextSecretFound(provider: "gemini")))
    }

    func testTheScannerCatchesABase64EncodedKey() {
        // A JSON encoder handed raw `Data` base64s it, and a plain substring
        // search would not see the key at all. This is the case that would
        // otherwise pass a clean sweep while leaking.
        let encoded = Data(Self.PPLX.utf8).base64EncodedString()
        let leaky = Data("{\"blob\":\"\(encoded)\"}".utf8)
        XCTAssertEqual(
            SyncGate.inspect(body: leaky, secrets: secrets(), syncEnabled: true, disclosureConfirmed: true),
            .failure(.plaintextSecretFound(provider: "perplexity"))
        )
    }

    func testTheScannerRunsOverBytesThatAreNotValidUtf8() {
        // `String(data:encoding:.utf8)` returns nil on malformed bytes, and a nil
        // there would silently skip the scan for exactly the body most worth
        // scanning. Latin-1 decodes every possible byte, so the scan always runs.
        var body = Data([0xFF, 0xFE, 0x00])
        body.append(Data(Self.GEMINI.utf8))
        XCTAssertEqual(
            SyncGate.inspect(body: body, secrets: secrets(), syncEnabled: true, disclosureConfirmed: true),
            .failure(.plaintextSecretFound(provider: "gemini"))
        )
    }

    func testARefusalNamesTheProviderAndNeverTheKey() {
        let message = SyncGate.refusalMessage(.plaintextSecretFound(provider: "gemini"))
        XCTAssertTrue(message.contains("gemini"))
        XCTAssertFalse(message.contains(Self.GEMINI))
        XCTAssertTrue(message.contains("Nothing was sent"))
    }

    // MARK: - A1: off means no request at all

    func testWithSyncOffNothingIsSent() throws {
        let (_, transport, engine) = harness(enabled: false)

        XCTAssertThrowsError(
            try engine.push(
                inputs: inputs(),
                passphrase: Self.PASSPHRASE,
                saltB64u: Self.SALT,
                now: 1,
                disclosureConfirmed: true,
                iterations: Self.FAST
            )
        ) {
            XCTAssertEqual($0 as? SyncEngineError, .refused(.syncIsOff))
        }

        // The criterion, literally. Not "the request contained no key" — there
        // is no request. `apps/macos` had no networking at all before this
        // feature, so this is the whole of the machine's egress.
        XCTAssertTrue(transport.bodies.isEmpty)
    }

    func testWithSyncOffNothingIsSentEvenAfterManyAttempts() throws {
        let (_, transport, engine) = harness(enabled: false)
        for tick in 1...25 {
            _ = try? engine.push(
                inputs: inputs(),
                passphrase: Self.PASSPHRASE,
                saltB64u: Self.SALT,
                now: tick,
                disclosureConfirmed: true,
                iterations: Self.FAST
            )
        }
        // A retry loop is how a "nothing leaves" guarantee usually erodes: the
        // first call refuses and the twentieth finds a path that does not check.
        XCTAssertTrue(transport.bodies.isEmpty)
    }

    func testOffIsTheDefault() {
        // A5. A stranger who never opens Settings never syncs, and the only way
        // to make that true is for the ABSENCE of a preference to mean off.
        let fresh = CloudSyncSettings(store: InMemoryKeyValueStore())
        XCTAssertFalse(fresh.isEnabled)
        XCTAssertEqual(fresh.state, .off)
        XCTAssertEqual(CloudSyncSettings.enabledDefault, false)
    }

    // MARK: - A2: nothing uploads before the sheet is confirmed

    func testNothingIsSentBeforeTheDisclosureIsConfirmed() throws {
        let (_, transport, engine) = harness(enabled: true)

        XCTAssertThrowsError(
            try engine.push(
                inputs: inputs(),
                passphrase: Self.PASSPHRASE,
                saltB64u: Self.SALT,
                now: 1,
                disclosureConfirmed: false,
                iterations: Self.FAST
            )
        ) {
            XCTAssertEqual($0 as? SyncEngineError, .refused(.notDisclosed))
        }
        XCTAssertTrue(transport.bodies.isEmpty)
    }

    // MARK: - On: what actually leaves

    func testWithSyncOnTheBodyIsCiphertextAndNeverAKey() throws {
        let (_, transport, engine) = harness(enabled: true)

        _ = try engine.push(
            inputs: inputs(),
            passphrase: Self.PASSPHRASE,
            saltB64u: Self.SALT,
            now: 1,
            disclosureConfirmed: true,
            iterations: Self.FAST
        )

        XCTAssertEqual(transport.bodies.count, 1)
        let body = try XCTUnwrap(transport.bodyStrings.first)

        // The literal check on the exact bytes the transport received. The type
        // already makes a plaintext unrepresentable; this asserts the property
        // survived encoding, which is where a type guarantee stops.
        XCTAssertFalse(body.contains(Self.GEMINI))
        XCTAssertFalse(body.contains(Self.PPLX))
        XCTAssertFalse(body.contains("sk-proj"))
        XCTAssertFalse(body.contains("pplx-"))
        XCTAssertFalse(body.contains(Self.PASSPHRASE))
        // And that something WAS sent, so the assertions above are not passing
        // against an empty string.
        XCTAssertTrue(body.contains("\"keys\""))
        XCTAssertTrue(body.contains("pbkdf2-sha256"))
    }

    func testThePassphraseNeverLeavesTheMachine() throws {
        let (_, transport, engine) = harness(enabled: true)
        _ = try engine.push(
            inputs: inputs(),
            passphrase: Self.PASSPHRASE,
            saltB64u: Self.SALT,
            now: 1,
            disclosureConfirmed: true,
            iterations: Self.FAST
        )
        // Neither the passphrase nor the key derived from it. The salt DOES
        // travel and must: a second Mac needs it to derive the same key.
        let body = try XCTUnwrap(transport.bodyStrings.first)
        XCTAssertFalse(body.contains(Self.PASSPHRASE))
        let derived = try SyncSeal.deriveKey(
            passphrase: Self.PASSPHRASE, saltB64u: Self.SALT, iterations: Self.FAST
        )
        let derivedB64 = derived.withUnsafeBytes { Data($0) }.base64urlEncodedString()
        XCTAssertFalse(body.contains(derivedB64))
        XCTAssertTrue(body.contains(Self.SALT))
    }

    func testWhatWasSealedCanBeOpenedBySomeoneWhoKnowsThePassphrase() throws {
        let (_, _, engine) = harness(enabled: true)
        let envelope = try engine.buildEnvelope(
            inputs: inputs(),
            passphrase: Self.PASSPHRASE,
            saltB64u: Self.SALT,
            now: 1,
            iterations: Self.FAST
        )
        let key = try SyncSeal.deriveKey(
            passphrase: Self.PASSPHRASE, saltB64u: Self.SALT, iterations: Self.FAST
        )
        // The other half of the guarantee. A payload nothing can open is not
        // privacy, it is a bug — the second Mac is the whole point of the
        // feature.
        let gemini = try XCTUnwrap(envelope.keys["gemini"])
        XCTAssertEqual(SyncSeal.open(gemini.secret, key: key), .opened(Self.GEMINI))
    }

    func testAWrongPassphraseCannotOpenIt() throws {
        let (_, _, engine) = harness(enabled: true)
        let envelope = try engine.buildEnvelope(
            inputs: inputs(),
            passphrase: Self.PASSPHRASE,
            saltB64u: Self.SALT,
            now: 1,
            iterations: Self.FAST
        )
        let wrong = try SyncSeal.deriveKey(
            passphrase: "not it", saltB64u: Self.SALT, iterations: Self.FAST
        )
        let gemini = try XCTUnwrap(envelope.keys["gemini"])
        XCTAssertEqual(SyncSeal.open(gemini.secret, key: wrong), .badKeyOrTampered)
    }

    func testAnEmptySecretIsNotSealedAsThoughAKeyExisted() throws {
        let (_, _, engine) = harness(enabled: true)
        var withBlank = inputs()
        withBlank.secrets["openai"] = "   "
        let envelope = try engine.buildEnvelope(
            inputs: withBlank, passphrase: Self.PASSPHRASE, saltB64u: Self.SALT, now: 1, iterations: Self.FAST
        )
        // Sealing whitespace would tell the other Mac an OpenAI key exists, and
        // that Mac would render a key row for a key nobody has.
        XCTAssertNil(envelope.keys["openai"])
        XCTAssertNotNil(envelope.keys["gemini"])
    }

    func testRefusesToBuildWithoutAPassphrase() {
        let (_, transport, engine) = harness(enabled: true)
        XCTAssertThrowsError(
            try engine.push(
                inputs: inputs(),
                passphrase: "",
                saltB64u: Self.SALT,
                now: 1,
                disclosureConfirmed: true,
                iterations: Self.FAST
            )
        ) {
            XCTAssertEqual($0 as? SyncEngineError, .noPassphrase)
        }
        XCTAssertTrue(transport.bodies.isEmpty)
    }

    func testCarriesEveryPlainFieldTheScopeDiscloses() throws {
        let (_, _, engine) = harness(enabled: true)
        let envelope = try engine.buildEnvelope(
            inputs: inputs(), passphrase: Self.PASSPHRASE, saltB64u: Self.SALT, now: 7, iterations: Self.FAST
        )
        for id in SyncScope.plainFieldIds {
            XCTAssertNotNil(envelope.fields[id], "the envelope is missing the disclosed field \(id)")
        }
        XCTAssertEqual(envelope.fields["deviceName"]?.value, "Loft mini")
        XCTAssertEqual(envelope.fields["appearance"]?.updatedAt, 7)
    }

    func testCarriesNothingTheScopeDoesNotDisclose() throws {
        let (_, _, engine) = harness(enabled: true)
        let envelope = try engine.buildEnvelope(
            inputs: inputs(), passphrase: Self.PASSPHRASE, saltB64u: Self.SALT, now: 1, iterations: Self.FAST
        )
        // The other direction of A2, and the one a disclosure test usually
        // misses: every uploaded field must be a disclosed field.
        let disclosed = Set(SyncScope.all.map(\.id))
        for id in envelope.fields.keys {
            XCTAssertTrue(disclosed.contains(id), "the envelope uploads \(id), which the sheet never names")
        }
    }

    // MARK: - Failure does not lose settings

    func testATransportFailureChangesNothingLocally() throws {
        let settings = CloudSyncSettings(store: InMemoryKeyValueStore())
        settings.isEnabled = true
        let transport = RecordingSyncTransport()
        transport.failure = SyncEngineError.transportFailed
        let engine = SyncEngine(settings: settings, transport: transport, deviceId: "dev_aaaaaaaaaaaaaaaa")

        XCTAssertThrowsError(
            try engine.push(
                inputs: inputs(),
                passphrase: Self.PASSPHRASE,
                saltB64u: Self.SALT,
                now: 1,
                disclosureConfirmed: true,
                iterations: Self.FAST
            )
        )
        // The row's stalled copy promises this: "your settings are unchanged on
        // this Mac and nothing was lost."
        XCTAssertTrue(settings.isEnabled)
        XCTAssertEqual(settings.saltB64u, nil)
    }

    // MARK: - The row's states

    func testStalledIsNotOff() {
        let settings = CloudSyncSettings(store: InMemoryKeyValueStore())
        settings.isEnabled = true
        settings.stalledSince = "13:04"
        XCTAssertEqual(settings.state, .stalled)

        settings.isEnabled = false
        // A machine whose sync is off must never read as "still trying".
        XCTAssertEqual(settings.state, .off)
        XCTAssertTrue(settings.detail(itemCount: 5).contains("sent nothing"))
    }

    func testEveryStateHasANonEmptyDetailLine() {
        for state in SyncState.allCases {
            let settings = CloudSyncSettings(store: InMemoryKeyValueStore())
            settings.isEnabled = state != .off
            if state == .stalled { settings.stalledSince = "13:04" }
            XCTAssertFalse(settings.detail(itemCount: 5).isEmpty, "\(state) has no detail line")
        }
    }

    func testStalledSaysNothingWasLost() {
        let settings = CloudSyncSettings(store: InMemoryKeyValueStore())
        settings.isEnabled = true
        settings.stalledSince = "13:04"
        let detail = settings.detail(itemCount: 5)
        XCTAssertTrue(detail.contains("13:04"))
        XCTAssertTrue(detail.contains("nothing was lost"))
    }
}
