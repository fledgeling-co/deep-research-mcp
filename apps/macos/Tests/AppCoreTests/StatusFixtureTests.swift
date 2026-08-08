import XCTest
@testable import AppCore

/// The shell's decoder, pinned to the widgets' decoder.
///
/// `AppCore.StatusSnapshot` and `DossierKit.WidgetSnapshot` decode the same
/// file. Two decoders of one contract is the drift hazard this repo has already
/// been bitten by twice, so both suites read
/// `packages/contract/src/status.fixtures.json` and assert against it rather
/// than each testing itself. Editing either decoder alone fails the other side.
///
/// This suite adds **no production code** to `apps/macos`. It only asserts that
/// the shell already reads what the fixture says, which is what makes the
/// fixture load-bearing rather than decorative.
final class StatusFixtureTests: XCTestCase {

    struct Fixtures: Decodable {
        struct Document: Decodable {
            let name: String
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
            let budgetCount: Int
            let fleetTotal: Int
            let fleetReachable: Int
            let attentionCount: Int
        }
        let documents: [Document]
    }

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

    static func loadFixtures() throws -> Fixtures {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/AppCoreTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/apps/macos
            .deletingLastPathComponent()  // …/apps
            .deletingLastPathComponent()  // repo root
        let data = try Data(
            contentsOf: repoRoot.appendingPathComponent("packages/contract/src/status.fixtures.json")
        )
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately: if the file cannot be read, everything below is
        // silently testing nothing.
        XCTAssertEqual(try Self.loadFixtures().documents.count, 4)
    }

    func testTheShellDecodesEveryDocumentToTheSameValuesTheWidgetsDo() throws {
        for document in try Self.loadFixtures().documents {
            let data = try JSONSerialization.data(withJSONObject: document.json.foundation)
            let snapshot = try JSONDecoder().decode(StatusSnapshot.self, from: data)
            let expect = document.expect
            let name = document.name

            XCTAssertEqual(snapshot.updatedAt, expect.updatedAtMillis, name)
            XCTAssertEqual(snapshot.machine.name, expect.machineName, name)
            XCTAssertEqual(snapshot.runs.count, expect.runCount, name)
            XCTAssertEqual(snapshot.budgets.count, expect.budgetCount, name)
            XCTAssertEqual(snapshot.fleet.total, expect.fleetTotal, name)
            XCTAssertEqual(snapshot.fleet.reachableCount, expect.fleetReachable, name)
            XCTAssertEqual(snapshot.attention.count, expect.attentionCount, name)

            // The widgets' "live run" is the most recently started unsettled
            // one; the shell's `liveRuns` is the same set. Where the fixture
            // says there is none, the shell must agree there is none.
            let live = snapshot.liveRuns.max { $0.startedAt < $1.startedAt }
            XCTAssertEqual(live?.id, expect.liveRunId, name)
            XCTAssertEqual(live?.title, expect.liveRunTitle, name)
            XCTAssertEqual(live?.state.rawValue, expect.liveRunState, name)
            XCTAssertEqual(live?.startedAt, expect.liveRunStartedAtMillis, name)
            XCTAssertEqual(live?.running, expect.liveRunRunning, name)
            XCTAssertEqual(live?.done, expect.liveRunDone, name)
            XCTAssertEqual(live?.retrying, expect.liveRunRetrying, name)
        }
    }

    /// The contract's money is `Decimal` **dollars**, not integer cents.
    ///
    /// This is worth an explicit assertion because the rest of the product works
    /// in integer cents — `DossierKit.Money`, `BudgetPosition`, `BudgetGuard` —
    /// and `StatusSnapshot` predates that decision. A reader that assumed cents
    /// would render `$41.20` as `$4,120.00` and a budget at 69% as one 6,900%
    /// over. The fixture is where the question is settled; this is the shell's
    /// half of the answer.
    func testTheShellReadsMoneyAsDecimalDollars() throws {
        let document = try Self.loadFixtures().documents.first { $0.name == "live-run" }!
        let data = try JSONSerialization.data(withJSONObject: document.json.foundation)
        let snapshot = try JSONDecoder().decode(StatusSnapshot.self, from: data)

        let gemini = snapshot.budgets.first { $0.provider == "Gemini" }!
        XCTAssertEqual(NSDecimalNumber(decimal: gemini.spent).doubleValue, 41.20, accuracy: 0.0001)
        XCTAssertEqual(NSDecimalNumber(decimal: gemini.limit).doubleValue, 60, accuracy: 0.0001)
        XCTAssertEqual(gemini.presentation.tone, .normal)

        let openai = snapshot.budgets.first { $0.provider == "OpenAI" }!
        XCTAssertEqual(openai.presentation.tone, .breached)
    }

    /// The additive-field promise in `StatusSnapshot`'s own doc comment, tested
    /// rather than asserted in prose. The fixture's fourth document carries
    /// fields no decoder in this repo knows about.
    func testAFieldFromTheFutureDoesNotBreakTheShell() throws {
        let document = try Self.loadFixtures().documents
            .first { $0.name == "shell-tolerates-unknown-fields" }!
        let data = try JSONSerialization.data(withJSONObject: document.json.foundation)
        let snapshot = try JSONDecoder().decode(StatusSnapshot.self, from: data)
        XCTAssertEqual(snapshot.liveRuns.first?.id, "r1")
        XCTAssertTrue(snapshot.hasLiveRun)
    }
}
