import XCTest
@testable import DossierKit

/// The widget decoder must read exactly what the Mac shell reads.
///
/// `AppCore.StatusSnapshot` and `DossierKit.WidgetSnapshot` decode the same
/// file. Two decoders of one contract is the drift hazard this repo has already
/// been bitten by twice — two device tables, with a real duplicate-key
/// reproduction — so the two are pinned to each other rather than each to
/// itself.
///
/// The counterpart lives at `apps/macos/Tests/AppCoreTests/StatusFixtureTests.swift`
/// and reads the same file. Editing either decoder alone fails the other side's
/// suite.
final class StatusContractTests: XCTestCase {

    struct Fixtures: Decodable {
        struct Document: Decodable {
            let name: String
            let note: String
            let json: JSONValue
            let expect: Expect
        }
        struct Expect: Decodable {
            let updatedAtMillis: Int
            let machineName: String
            let runCount: Int
            let liveRunId: String?
            let liveRunTitle: String?
            let liveRunState: String?
            let liveRunStartedAtMillis: Int?
            let liveRunRunning: Int?
            let liveRunDone: Int?
            let liveRunRetrying: Int?
            let liveRunCostBand: String?
            let budgetCount: Int
            let tightestBudgetProvider: String?
            let tightestBudgetTone: String?
            let tightestBudgetMeter: String?
            let fleetTotal: Int
            let fleetReachable: Int
            let spendThisMonthCents: Int?
            let attentionCount: Int
        }
        let documents: [Document]
    }

    /// Just enough of a JSON tree to carry a document back out as bytes. The
    /// fixture holds real documents rather than escaped strings so both suites
    /// read them as JSON and a malformed one fails loudly here.
    enum JSONValue: Decodable {
        case object([String: JSONValue])
        case array([JSONValue])
        case string(String)
        case number(Double)
        case bool(Bool)
        case null

        init(from decoder: Decoder) throws {
            let single = try decoder.singleValueContainer()
            if single.decodeNil() { self = .null; return }
            if let value = try? single.decode(Bool.self) { self = .bool(value); return }
            if let value = try? single.decode(Double.self) { self = .number(value); return }
            if let value = try? single.decode(String.self) { self = .string(value); return }
            if let value = try? single.decode([JSONValue].self) { self = .array(value); return }
            self = .object(try single.decode([String: JSONValue].self))
        }

        var foundation: Any {
            switch self {
            case let .object(v): return v.mapValues(\.foundation)
            case let .array(v): return v.map(\.foundation)
            case let .string(v): return v
            case let .number(v): return v
            case let .bool(v): return v
            case .null: return NSNull()
            }
        }
    }

    /// The fixture is read from `packages/contract` rather than copied here.
    /// Copying it would create the second copy this whole approach exists to
    /// prevent.
    static func loadFixtures() throws -> Fixtures {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/DossierKitTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/packages/dossier-kit
            .deletingLastPathComponent()  // …/packages
            .deletingLastPathComponent()  // repo root
        let data = try Data(
            contentsOf: repoRoot.appendingPathComponent("packages/contract/src/status.fixtures.json")
        )
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    static func bytes(of document: Fixtures.Document) throws -> Data {
        try JSONSerialization.data(withJSONObject: document.json.foundation)
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately: if the file cannot be read, the parity suite
        // below is silently testing nothing.
        let fixtures = try Self.loadFixtures()
        XCTAssertEqual(fixtures.documents.count, 4)
        XCTAssertTrue(fixtures.documents.contains { $0.name == "live-run" })
    }

    func testEveryDocumentDecodesToTheExpectedValues() throws {
        for document in try Self.loadFixtures().documents {
            let snapshot = try JSONDecoder().decode(
                WidgetSnapshot.self, from: Self.bytes(of: document)
            )
            let expect = document.expect
            let name = document.name

            XCTAssertEqual(snapshot.updatedAtMillis, expect.updatedAtMillis, name)
            XCTAssertEqual(snapshot.machineName, expect.machineName, name)
            XCTAssertEqual(snapshot.runs.count, expect.runCount, name)
            XCTAssertEqual(snapshot.liveRun?.id, expect.liveRunId, name)
            XCTAssertEqual(snapshot.liveRun?.title, expect.liveRunTitle, name)
            XCTAssertEqual(snapshot.liveRun?.state.rawValue, expect.liveRunState, name)
            XCTAssertEqual(snapshot.liveRun?.startedAtMillis, expect.liveRunStartedAtMillis, name)
            XCTAssertEqual(snapshot.liveRun?.running, expect.liveRunRunning, name)
            XCTAssertEqual(snapshot.liveRun?.done, expect.liveRunDone, name)
            XCTAssertEqual(snapshot.liveRun?.retrying, expect.liveRunRetrying, name)
            XCTAssertEqual(snapshot.liveRun?.costBand?.formatted, expect.liveRunCostBand, name)
            XCTAssertEqual(snapshot.budgets.count, expect.budgetCount, name)
            XCTAssertEqual(snapshot.budgetsByPressure.first?.provider,
                           expect.tightestBudgetProvider, name)
            XCTAssertEqual(snapshot.budgetsByPressure.first?.position.tone.rawValue,
                           expect.tightestBudgetTone, name)
            XCTAssertEqual(snapshot.budgetsByPressure.first?.position.meter.rawValue,
                           expect.tightestBudgetMeter, name)
            XCTAssertEqual(snapshot.fleet.total, expect.fleetTotal, name)
            XCTAssertEqual(snapshot.fleet.reachable, expect.fleetReachable, name)
            XCTAssertEqual(snapshot.spendThisMonth?.spentCents, expect.spendThisMonthCents, name)
            XCTAssertEqual(snapshot.attention.count, expect.attentionCount, name)
        }
    }

    /// The money question that nearly shipped wrong.
    ///
    /// The status contract carries `Decimal` **dollars**; everything else in this
    /// package is integer **cents**. A reader that guessed cents would render
    /// `$41.20` as `$4,120.00` and a budget at 69% as one 6,900% over. The
    /// fixture is the thing that decides which, and this is the assertion that
    /// reads it.
    func testMoneyIsDecimalDollarsOnTheWireAndCentsInTheRules() throws {
        // Decoded from literal bytes rather than through the fixture harness.
        // `JSONValue` carries numbers as `Double`, so re-serialising a document
        // turns 41.20 into 41.200000000000003 — a defect of the harness, not of
        // the decoder, and the reason exactness is asserted here instead.
        let literal = """
        {"id":"b1","provider":"Gemini","spent":41.20,"limit":60,"period":"Aug","periodLong":"August"}
        """
        let exact = try JSONDecoder().decode(WidgetSnapshot.Budget.self, from: Data(literal.utf8))
        XCTAssertEqual(exact.spentUsd, Decimal(string: "41.20"), "Decimal decoding is exact")
        XCTAssertEqual(exact.spentCents, 4120)
        XCTAssertEqual(exact.limitCents, 6000)
        XCTAssertEqual(Money.pair(spent: exact.spentCents, limit: exact.limitCents, .compact),
                       "$41.20 / $60")
        XCTAssertEqual(exact.position.tone, .normal)

        // And the same values arrive through the fixture, which is what pins the
        // two decoders to each other.
        let live = try Self.loadFixtures().documents.first { $0.name == "live-run" }!
        let snapshot = try JSONDecoder().decode(WidgetSnapshot.self, from: Self.bytes(of: live))
        let gemini = snapshot.budgets.first { $0.provider == "Gemini" }!
        XCTAssertEqual(gemini.spentCents, 4120)
        XCTAssertEqual(gemini.limitCents, 6000)
        XCTAssertEqual(snapshot.spendThisMonth?.spentCents, 5860)
    }

    /// The conversion has to round the way a ceiling check needs it to.
    func testDollarsToCentsIsExactAcrossTheAwkwardValues() {
        let cases: [(String, Cents)] = [
            ("0", 0), ("0.01", 1), ("41.20", 4120), ("58.60", 5860),
            ("25", 2500), ("0.005", 1), ("0.004", 0), ("1234.56", 123456),
        ]
        for (text, expected) in cases {
            XCTAssertEqual(centsFromDecimalUsd(Decimal(string: text)!), expected, text)
        }
    }

    /// A snapshot written by a newer writer must not break an older reader.
    /// `StatusSnapshot`'s own contract note promises this in one direction; this
    /// asserts it in the other.
    func testAFieldFromTheFutureDecodesWithoutThrowing() throws {
        let document = try Self.loadFixtures().documents
            .first { $0.name == "shell-tolerates-unknown-fields" }!
        let snapshot = try JSONDecoder().decode(
            WidgetSnapshot.self, from: Self.bytes(of: document)
        )
        XCTAssertEqual(snapshot.liveRun?.id, "r1")
    }

    /// The additive field the large widget needs and no writer produces yet. Its
    /// absence must be a normal empty state, not a hole.
    func testTheLatestReportIsOptionalUntilAWriterEmitsIt() throws {
        let documents = try Self.loadFixtures().documents
        let withReport = try JSONDecoder().decode(
            WidgetSnapshot.self,
            from: Self.bytes(of: documents.first { $0.name == "live-run" }!)
        )
        XCTAssertEqual(withReport.latestReport?.independentDomains, 31)

        let without = try JSONDecoder().decode(
            WidgetSnapshot.self,
            from: Self.bytes(of: documents.first { $0.name == "shell-tolerates-unknown-fields" }!)
        )
        XCTAssertNil(without.latestReport)
        let entry = WidgetEntries.paper(without, family: .large, at: Date())
        XCTAssertNil(entry.report)
        XCTAssertFalse(entry.isBlank, "a missing report is an empty state, not a hole")
    }

    /// An unrecognised run state decodes to `paused` rather than throwing, so a
    /// newer writer cannot blank every widget on the device. Paused is still
    /// watchdogged, so this cannot become the stuck-forever case either.
    func testAnUnknownRunStateDegradesToPausedRatherThanThrowing() throws {
        let json = """
        {"version":1,"updatedAt":1769999998000,"machine":{"id":"m","name":"Studio Mac","keyed":true},
         "runs":[{"id":"r1","title":"t","runner":"","startedAt":1769999276000,"state":"quiescing"}],
         "budgets":[],"fleet":{"devices":[]},"attention":[]}
        """
        let snapshot = try JSONDecoder().decode(WidgetSnapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snapshot.runs.first?.state, .paused)

        let stale = Date(timeIntervalSince1970: 1_769_999_998 + ActivityLifecycle.stallDeadline + 1)
        XCTAssertEqual(
            ActivityLifecycle.phase(
                of: snapshot.runs[0], snapshotUpdatedAtMillis: snapshot.updatedAtMillis, now: stale
            ),
            .settled(.stalled)
        )
    }
}
