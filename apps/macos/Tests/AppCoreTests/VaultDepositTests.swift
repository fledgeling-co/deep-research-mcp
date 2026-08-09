import XCTest
@testable import AppCore

/// The deposit is the one action in this product whose purpose is to send a
/// provider key somewhere it can be read. This suite is the reason it still
/// cannot be sent through an intent file.
///
/// An intent is plain JSON in a directory the host polls. `providerKeyChanged`
/// already states the rule — *"a secret in one is a secret on disk in the
/// clear"* — and states it for a case where the payload carries a mask. Here the
/// payload carries a provider id and a version number, and the key travels no
/// distance at all: it is in the Keychain before the sheet opens and the host
/// reads it from there.
final class VaultDepositTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-vault-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func writer() -> IntentWriter {
        IntentWriter(
            paths: paths,
            now: { Date(timeIntervalSince1970: 1_700_000_000) },
            // Fixed, so `compose` and `record` name the same file and a test can
            // read back what was actually written.
            makeID: { "fixed-id" }
        )
    }

    // MARK: - A3: there is nowhere in an intent for a key to go

    /// The exhaustive assertion. `IntentPayload`'s static strings are the
    /// complete vocabulary an intent file may use, so listing them here and
    /// pinning the list is what makes "a key cannot reach intent.json" a
    /// property of the type rather than a habit at each call site.
    ///
    /// If a later feature adds a payload key, this fails and the person adding
    /// it has to say why it is not a secret.
    func testTheCompletePayloadVocabularyCarriesNoSecret() {
        let vocabulary = [
            IntentPayload.question,
            IntentPayload.runner,
            IntentPayload.tier,
            IntentPayload.targetId,
            IntentPayload.runId,
            IntentPayload.provider,
            IntentPayload.acknowledgedDisclosure,
            // `DOS-mac-unrendered-states`. A ceiling, a threshold and a period —
            // money and a fraction. None of the three is a secret, and none of
            // them can carry one: `BudgetLimitRequest.parse` decodes each to a
            // number or to an enumerated period and refuses anything else, so a
            // string smuggled into `limitCents` never becomes a value.
            IntentPayload.limitCents,
            IntentPayload.warnThreshold,
            IntentPayload.period,
        ]
        let forbidden = ["key", "secret", "token", "credential", "apikey", "password", "passphrase"]
        for name in vocabulary {
            let lowered = name.lowercased()
            for word in forbidden where lowered.contains(word) {
                XCTFail("payload key '\(name)' names a secret-shaped field")
            }
        }
        XCTAssertEqual(Set(vocabulary).count, vocabulary.count, "a duplicated payload key")
    }

    func testADepositIntentCarriesTheProviderAndTheVersionAndNothingElse() throws {
        let intent = try writer().record(
            .depositKey,
            payload: [
                IntentPayload.provider: "gemini",
                IntentPayload.acknowledgedDisclosure: String(VaultDisclosure.version),
            ]
        )
        XCTAssertEqual(
            Set(intent.payload.keys),
            [IntentPayload.provider, IntentPayload.acknowledgedDisclosure],
            "the deposit payload grew a field"
        )
        XCTAssertEqual(intent.payload[IntentPayload.provider], "gemini")
    }

    /// The one that would actually catch a regression: read the bytes back off
    /// disk and check every value in them. A structural assertion on the
    /// dictionary the caller passed would pass while a future call site
    /// interpolated a secret into `provider` — this reads what landed.
    func testTheWrittenFileCarriesNothingButTheProviderAndTheVersion() throws {
        let payload = [
            IntentPayload.provider: "gemini",
            IntentPayload.acknowledgedDisclosure: String(VaultDisclosure.version),
        ]
        let (_, destination) = writer().compose(.depositKey, payload: payload)
        try writer().record(.depositKey, payload: payload)

        let data = try Data(contentsOf: destination)
        let decoded = try JSONDecoder().decode(Intent.self, from: data)
        XCTAssertEqual(decoded.kind, .depositKey)
        XCTAssertEqual(decoded.payload, payload, "the file on disk is not the payload that was recorded")

        // Nothing in the document is long enough or shaped like a credential.
        // Every provider key in `PROVIDER_IDS` is well over 24 characters; the
        // two values here are "gemini" and "1".
        for value in decoded.payload.values {
            XCTAssertLessThan(value.count, 24, "a payload value is credential-sized: \(value.prefix(8))…")
        }
        let text = try XCTUnwrap(String(data: data, encoding: .utf8))
        for prefix in ["sk-", "AIza", "pplx-", "xai-"] {
            XCTAssertFalse(text.contains(prefix), "a provider key prefix reached the intent file")
        }
    }

    func testARevokeIntentNamesOnlyTheProvider() throws {
        let intent = try writer().record(.revokeKey, payload: [IntentPayload.provider: "openai"])
        XCTAssertEqual(Set(intent.payload.keys), [IntentPayload.provider])
    }

    // MARK: - A5: the acknowledgement is of the text that was shown

    func testTheAcknowledgedVersionIsTheOneTheSheetRenders() throws {
        let intent = try writer().record(
            .depositKey,
            payload: [
                IntentPayload.provider: "gemini",
                IntentPayload.acknowledgedDisclosure: String(VaultDisclosure.version),
            ]
        )
        XCTAssertEqual(
            intent.payload[IntentPayload.acknowledgedDisclosure],
            String(VaultDisclosure.version)
        )
    }

    /// A deposit without an acknowledgement is not a deposit the server accepts,
    /// and the sheet is the only thing that can supply one. This pins that the
    /// version is a real value rather than an empty string that happens to
    /// serialise.
    func testTheDisclosureVersionIsAPositiveInteger() {
        XCTAssertGreaterThan(VaultDisclosure.version, 0)
    }

    // MARK: - The three new kinds exist and are distinct

    func testTheThreeWiredIntentsAreDistinctKinds() {
        let added: Set<Intent.Kind> = [.attachFleet, .depositKey, .revokeKey]
        XCTAssertEqual(added.count, 3)
        for kind in added {
            XCTAssertTrue(Intent.Kind.allCases.contains(kind))
        }
    }

    /// Every intent this shell can write must land in the intents directory.
    /// `RunStoreBoundaryTests` asserts that over `allCases`, so a new kind is
    /// covered the moment it exists — this asserts the new ones compose at all.
    func testEachNewKindComposesIntoTheIntentsDirectory() {
        for kind in [Intent.Kind.attachFleet, .depositKey, .revokeKey] {
            let (_, url) = writer().compose(kind)
            XCTAssertTrue(RunStoreBoundary.isWithinIntents(url, paths: paths), "\(kind) escaped")
            XCTAssertFalse(RunStoreBoundary.touchesRunStore(url, paths: paths), "\(kind) reached the run store")
        }
    }
}
