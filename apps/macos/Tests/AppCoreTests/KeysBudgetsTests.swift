import XCTest
@testable import AppCore

/// Provider keys and the Keys & budgets board.
///
/// Two things are asserted here that nothing else can assert: that a key never
/// reaches a presentation type, and that a meter at its ceiling is never a
/// filled red bar. The first is a security property of the type graph; the
/// second is DESIGN.md §7's "single easiest thing on this screen to get wrong".
final class KeysBudgetsTests: XCTestCase {

    private func store() -> (ProviderKeyStore, InMemorySecretBackend) {
        let backend = InMemorySecretBackend()
        return (ProviderKeyStore(backend: backend), backend)
    }

    private var gemini: ProviderDescriptorLite {
        ProviderDescriptorLite.all.first { $0.id == "gemini" }!
    }

    // MARK: - The store

    func testStoresAKeyAndReturnsOnlyItsMask() throws {
        let (keys, _) = store()
        let presence = try keys.store("AIzaSyD-9tGf0xample3f9a", for: gemini)
        XCTAssertEqual(presence.maskedKey, "sk-••••••••••••••••3f9a")
        XCTAssertTrue(presence.isSet)
    }

    func testTheSecretRoundTripsButOnlyThroughTheSecretAccessor() throws {
        let (keys, _) = store()
        try keys.store("AIzaSyD-9tGf0xample3f9a", for: gemini)
        // The run path can read it...
        XCTAssertEqual(try keys.secret(for: gemini), "AIzaSyD-9tGf0xample3f9a")
        // ...and the presentation type has nowhere to put it.
        let presence = keys.presence(for: [gemini])[0]
        XCTAssertFalse(presence.maskedKey?.contains("AIzaSy") ?? false)
        XCTAssertEqual(presence.maskedKey, "sk-••••••••••••••••3f9a")
    }

    func testAnEmptyKeyClearsRatherThanStoringNothing() throws {
        let (keys, backend) = store()
        try keys.store("some-real-key-9999", for: gemini)
        try keys.store("   ", for: gemini)
        XCTAssertNil(try backend.get(account: "gemini"))
        XCTAssertFalse(keys.presence(for: [gemini])[0].isSet)
    }

    func testRemovingAKeyTwiceIsNotAnError() throws {
        let (keys, _) = store()
        try keys.store("a-key-1234", for: gemini)
        XCTAssertNoThrow(try keys.remove(gemini))
        // Deleting something already absent is the outcome the caller wanted.
        XCTAssertNoThrow(try keys.remove(gemini))
    }

    func testAMaskIsAConstantWidthWhateverTheKeyLength() {
        let short = ProviderKeyStore.mask("abcd1234", prefix: "sk-")
        let long = ProviderKeyStore.mask(String(repeating: "a", count: 400) + "1234", prefix: "sk-")
        XCTAssertEqual(short, long)
        XCTAssertEqual(short.count, ProviderKeyStore.maskedWidth)
    }

    func testTheMaskMatchesTheMockAndTheOtherTwoImplementations() {
        // Byte-identical to `maskKey` in packages/contract and `KeyMask` in
        // packages/dossier-kit, and to the macOS mock's own key rows.
        XCTAssertEqual(
            ProviderKeyStore.mask("AIzaSyD-9tGf0xample3f9a", prefix: "sk-"),
            "sk-••••••••••••••••3f9a"
        )
        XCTAssertEqual(
            ProviderKeyStore.mask("pplx-abcdefghijkl1c07", prefix: "pplx-"),
            "pplx-••••••••••••••1c07"
        )
    }

    func testAMaskNeverCarriesTheMiddleOfTheKey() {
        let masked = ProviderKeyStore.mask("sk-SUPERSECRETMIDDLE9999", prefix: "sk-")
        XCTAssertFalse(masked.contains("SUPERSECRET"))
        XCTAssertTrue(masked.hasSuffix("9999"))
    }

    // MARK: - The board

    func testEveryProviderGetsARowIncludingTheUnsetOnes() {
        let model = KeysBudgetsModel.build(presence: [], budgets: [])
        XCTAssertEqual(model.rows.count, ProviderDescriptorLite.all.count)
        // The mock's fourth card is a dashed "not set" row with a Get a key
        // link. Dropping it would leave a stranger with no way to add a key.
        XCTAssertTrue(model.rows.allSatisfy { !$0.presence.isSet })
        XCTAssertTrue(model.isEmpty)
    }

    /// The provider list, pinned to the same fixture the contract and the kit read.
    ///
    /// `AppCore` imports no other module by design (its SPM target declares no
    /// dependencies), so it restates the list. This is what stops the
    /// restatement drifting into a second opinion about which providers exist or
    /// where a stranger goes to get a key.
    func testProvidersMatchTheSharedFixture() throws {
        struct Fixtures: Decodable {
            struct ProviderCase: Decodable {
                let id: String
                let label: String
                let consoleUrl: String
                let keyPrefix: String
            }
            let providers: [ProviderCase]
        }
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/AppCoreTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/apps/macos
            .deletingLastPathComponent()  // …/apps
            .deletingLastPathComponent()  // repo root
        let url = repoRoot.appendingPathComponent("packages/contract/src/budget.fixtures.json")
        let fixtures = try JSONDecoder().decode(Fixtures.self, from: try Data(contentsOf: url))

        XCTAssertFalse(fixtures.providers.isEmpty, "the fixture file must be reachable")
        XCTAssertEqual(ProviderDescriptorLite.all.map(\.id), fixtures.providers.map(\.id))
        for fixture in fixtures.providers {
            let descriptor = ProviderDescriptorLite.all.first { $0.id == fixture.id }
            XCTAssertEqual(descriptor?.label, fixture.label)
            XCTAssertEqual(descriptor?.consoleURL, fixture.consoleUrl)
            XCTAssertEqual(descriptor?.keyPrefix, fixture.keyPrefix)
        }
    }

    func testEveryProviderHasSomewhereToGetAKey() {
        for descriptor in ProviderDescriptorLite.all {
            XCTAssertTrue(descriptor.consoleURL.hasPrefix("https://"), descriptor.id)
            XCTAssertNotNil(URL(string: descriptor.consoleURL), descriptor.id)
        }
    }

    func testTheMocksGeminiRow() {
        let model = KeysBudgetsModel.build(
            presence: [KeyPresence(provider: "gemini", maskedKey: "sk-••••••••••••••••3f9a")],
            budgets: [.init(id: "b1", provider: "gemini", spent: 41.20, limit: 60, period: "Aug")]
        )
        let row = model.rows.first { $0.descriptor.id == "gemini" }!
        XCTAssertEqual(row.tone, .normal)
        XCTAssertEqual(row.pair, "$41.20 / $60.00")
        XCTAssertEqual(row.chip.title, "Set")
        XCTAssertNil(row.statusLine)
        XCTAssertEqual(row.editTitle, "Edit budget")
    }

    func testTheMocksWarnedPerplexityRow() {
        let model = KeysBudgetsModel.build(
            presence: [KeyPresence(provider: "perplexity", maskedKey: "pplx-••••••••••••••1c07")],
            budgets: [.init(id: "b2", provider: "perplexity", spent: 17.40, limit: 20, period: "Aug")]
        )
        let row = model.rows.first { $0.descriptor.id == "perplexity" }!
        XCTAssertEqual(row.tone, .warning)
        XCTAssertEqual(row.chip.title, "87% used")
        XCTAssertEqual(row.statusLine, "$2.60 left — a max run would be refused.")
        XCTAssertEqual(row.pair, "$17.40 / $20.00")
    }

    func testTheMocksBreachedOpenAIRow() {
        let model = KeysBudgetsModel.build(
            presence: [KeyPresence(provider: "openai", maskedKey: "sk-proj-•••••••••••4b2e")],
            budgets: [.init(id: "b3", provider: "openai", spent: 25, limit: 25, period: "Aug")]
        )
        let row = model.rows.first { $0.descriptor.id == "openai" }!
        XCTAssertEqual(row.tone, .breached)
        XCTAssertEqual(row.chip.title, "✕ Over budget")
        XCTAssertEqual(row.editTitle, "Raise limit")
        XCTAssertEqual(
            row.statusLine,
            "Ceiling reached. Runs using this key are refused until 1 Sep, or raise the limit."
        )
    }

    func testABreachedRowIsHatchedAndNeverAFilledRedBar() {
        let model = KeysBudgetsModel.build(
            presence: [],
            budgets: [.init(id: "b3", provider: "openai", spent: 40, limit: 25, period: "Aug")]
        )
        let row = model.rows.first { $0.descriptor.id == "openai" }!
        XCTAssertEqual(row.presentation.style, .hatched)
        // `MeterStyle` has no red case at all, which is why this rule cannot be
        // broken by editing a view. Asserted anyway so the enum stays that way.
        if case .inkFill = row.presentation.style {
            XCTFail("a breached meter must never be an ink fill either")
        }
    }

    func testThisScreenSpendsNoFilledRed() {
        // A breached card already carries an `--error` border and wash. A filled
        // proof-red beside it would ask the reader to rank two reds, and the
        // breach would lose (DESIGN.md §2).
        let model = KeysBudgetsModel.build(
            presence: [],
            budgets: [.init(id: "b3", provider: "openai", spent: 25, limit: 25, period: "Aug")]
        )
        XCTAssertEqual(model.accentBudget.filledRedMoments.count, 0)
        XCTAssertTrue(model.accentBudget.isWithinBudget)
    }

    func testAKeyWithNoCeilingDrawsNoMeterAndBlocksNothing() {
        let model = KeysBudgetsModel.build(
            presence: [KeyPresence(provider: "xai", maskedKey: "xai-•••••••••••••••9999")],
            budgets: []
        )
        let row = model.rows.first { $0.descriptor.id == "xai" }!
        XCTAssertFalse(row.hasBudget)
        XCTAssertNil(row.statusLine)
        XCTAssertNil(row.warnFootnote)
        XCTAssertEqual(row.editTitle, "Set a budget")
    }

    func testTheThresholdIsStatedOnTheRow() {
        // A threshold you cannot see is a threshold you cannot trust to fire.
        let model = KeysBudgetsModel.build(
            presence: [],
            budgets: [.init(id: "b1", provider: "gemini", spent: 1, limit: 60, period: "Aug")]
        )
        let row = model.rows.first { $0.descriptor.id == "gemini" }!
        XCTAssertEqual(row.warnFootnote, "Warn at 80% · email + push")
    }

    func testTheTightestBudgetComesFirst() {
        let model = KeysBudgetsModel.build(
            presence: [],
            budgets: [
                .init(id: "b1", provider: "gemini", spent: 5, limit: 60, period: "Aug"),
                .init(id: "b3", provider: "openai", spent: 25, limit: 25, period: "Aug"),
                .init(id: "b2", provider: "perplexity", spent: 17.4, limit: 20, period: "Aug"),
            ]
        )
        // Ordering by provider name would bury the one about to refuse a run.
        XCTAssertEqual(model.tightestFirst.map(\.descriptor.id), ["openai", "perplexity", "gemini"])
    }

    func testAPeriodTheShellCannotNameDoesNotProduceAnInventedDate() {
        let model = KeysBudgetsModel.build(
            presence: [],
            budgets: [.init(id: "b1", provider: "gemini", spent: 60, limit: 60, period: "rolling 30 days")]
        )
        let row = model.rows.first { $0.descriptor.id == "gemini" }!
        XCTAssertEqual(
            row.statusLine,
            "Ceiling reached. Runs using this key are refused until the period resets, or raise the limit."
        )
    }

    func testDecemberRollsOverToJanuary() {
        let model = KeysBudgetsModel.build(
            presence: [],
            budgets: [.init(id: "b1", provider: "gemini", spent: 60, limit: 60, period: "Dec")]
        )
        let row = model.rows.first { $0.descriptor.id == "gemini" }!
        XCTAssertEqual(row.statusLine?.contains("until 1 Jan"), true)
    }

    // MARK: - The intent boundary

    func testAKeyIntentCarriesTheMaskAndNeverTheSecret() throws {
        let writer = IntentWriter(paths: .default(), now: { Date(timeIntervalSince1970: 1) })
        let (intent, _) = writer.compose(
            .providerKeyChanged,
            payload: ["provider": "gemini", "maskedKey": "sk-••••••••••••••••3f9a"]
        )
        let encoded = String(data: try JSONEncoder().encode(intent), encoding: .utf8) ?? ""
        // An intent is a plain JSON document in a directory the writer polls.
        // A secret in one is a secret on disk in the clear.
        XCTAssertTrue(encoded.contains("•"))
        XCTAssertFalse(encoded.contains("AIzaSy"))
        XCTAssertEqual(intent.payload["maskedKey"], "sk-••••••••••••••••3f9a")
    }

    func testBothNewIntentKindsAreDeclared() {
        XCTAssertTrue(Intent.Kind.allCases.contains(.setBudget))
        XCTAssertTrue(Intent.Kind.allCases.contains(.providerKeyChanged))
    }
}
