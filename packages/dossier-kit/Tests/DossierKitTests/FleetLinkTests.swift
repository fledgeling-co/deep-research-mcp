import XCTest
@testable import DossierKit

/// The Swift fleet-link vocabulary must be the TypeScript fleet-link vocabulary.
///
/// This suite reads `packages/contract/src/fleet-link.fixtures.json`, the same
/// file `entitlement.test.ts` reads, so the two sides are pinned to each other
/// rather than each to itself (CP §6.10). Editing either implementation alone
/// fails here.
///
/// The view that renders this is deferred — it needs a networking path
/// `DOS-macos-shell` owns — so what is tested is the decision layer, which is
/// the part worth getting wrong: which states exist, what each one says, and
/// which of them may offer an action.
final class FleetLinkParityTests: XCTestCase {

    // MARK: - The shared fixture table

    private struct Fixtures: Decodable {
        struct StateCase: Decodable {
            let name: String
            let incumbent: String?
            let caller: String
            let state: String
        }
        struct OutcomeCase: Decodable {
            let name: String
            let outcome: FleetLinkOutcome
            let state: String
            let adopted: Int?
        }
        let states: [StateCase]
        let outcomes: [OutcomeCase]
    }

    /// Located from `#filePath` rather than bundled as an SPM resource: the file
    /// belongs to `packages/contract` and copying it here would create the second
    /// copy this whole approach exists to prevent.
    private static func loadFixtures() throws -> Fixtures {
        let here = URL(fileURLWithPath: #filePath)
        let repoRoot = here
            .deletingLastPathComponent()  // …/Tests/DossierKitTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/packages/dossier-kit
            .deletingLastPathComponent()  // …/packages
            .deletingLastPathComponent()  // repo root
        let fixtures = repoRoot
            .appendingPathComponent("packages/contract/src/fleet-link.fixtures.json")
        let data = try Data(contentsOf: fixtures)
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    func testFixtureFileIsReachable() throws {
        // If this fails the parity suite below is silently testing nothing, so
        // it is asserted separately rather than left to a confusing cascade.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.states.isEmpty)
        XCTAssertFalse(fixtures.outcomes.isEmpty)
    }

    // MARK: - The state, given whoever holds the fleet

    func testStateMatchesTheContract() throws {
        for row in try Self.loadFixtures().states {
            let resolved = fleetLinkState(
                incumbentAccountId: row.incumbent,
                callerAccountId: row.caller
            )
            XCTAssertEqual(resolved.rawValue, row.state, row.name)
        }
    }

    /// The wire spellings, which are the actual contract between the two sides.
    func testWireSpellingsMatch() {
        XCTAssertEqual(FleetLinkState.unlinked.rawValue, "unlinked")
        XCTAssertEqual(FleetLinkState.linked.rawValue, "linked")
        XCTAssertEqual(FleetLinkState.ownedElsewhere.rawValue, "owned-elsewhere")
        XCTAssertEqual(FleetLinkState.allCases.count, 3)
    }

    // MARK: - The outcome

    func testOutcomeDecodesAndProjects() throws {
        for row in try Self.loadFixtures().outcomes {
            XCTAssertEqual(row.outcome.state.rawValue, row.state, row.name)
            XCTAssertEqual(row.outcome.adopted, row.adopted, row.name)
        }
    }

    /// The refusal carries no count. In Swift the enum makes it unrepresentable
    /// rather than merely absent, which is the same property the TypeScript
    /// discriminated union has.
    func testRefusalCarriesNoCount() {
        XCTAssertNil(FleetLinkOutcome.ownedElsewhere.adopted)
        XCTAssertEqual(FleetLinkOutcome.linked(adopted: 2).adopted, 2)
        XCTAssertEqual(FleetLinkOutcome.alreadyLinked(adopted: 0).adopted, 0)
    }

    func testUnknownOutcomeIsRejectedRatherThanGuessed() {
        let data = Data(#"{"kind":"whatever"}"#.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(FleetLinkOutcome.self, from: data))
    }

    // MARK: - What a surface may do with it

    /// A refusal that cannot be retried must not offer a control that invites a
    /// retry. Pressing again can only ever fail the same way.
    func testOnlyAnUnlinkedFleetOffersAnAction() {
        XCTAssertTrue(FleetLinkState.unlinked.offersAttach)
        XCTAssertFalse(FleetLinkState.linked.offersAttach)
        XCTAssertFalse(FleetLinkState.ownedElsewhere.offersAttach)
    }

    /// Stated, never blank — the same rule the cloud-unavailable note is held to.
    func testEveryStateSaysSomething() {
        for state in FleetLinkState.allCases {
            XCTAssertGreaterThan(state.accountDetail.count, 20, state.rawValue)
        }
    }

    /// The refusal copy is one sentence in both languages, not two that drift.
    func testRefusalCopyIsTheContractsOwn() {
        XCTAssertEqual(FleetLinkState.ownedElsewhere.accountDetail, fleetLinkTakenNote)
        XCTAssertTrue(fleetLinkTakenNote.contains("another account"))
    }

    /// The state never names the account that holds the fleet.
    func testStateNeverNamesTheHolder() throws {
        for row in try Self.loadFixtures().states {
            let resolved = fleetLinkState(
                incumbentAccountId: row.incumbent,
                callerAccountId: row.caller
            )
            XCTAssertFalse(resolved.accountDetail.contains("acct_"), row.name)
        }
    }
}
