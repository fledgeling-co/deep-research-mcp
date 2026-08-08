import XCTest
@testable import AppCore

/// The Mac's disclosure list must be the contract's payload list.
///
/// This is the assertion that makes acceptance A2 hold across a language
/// boundary. The Mac is BOTH the thing that uploads and the thing that shows the
/// sheet, so a Swift list that fell behind `SYNC_SCOPE` in
/// `packages/contract/src/sync.ts` would disclose five items and upload six
/// with nothing failing anywhere — the sheet would be wrong and every test on
/// either side would still be green.
///
/// It reads `packages/contract/src/sync.fixtures.json`, the same file the seal
/// is pinned by, so the two lists are pinned to each other rather than each to
/// itself (CP §6.10).
final class SyncScopeTests: XCTestCase {

    private struct Fixtures: Decodable {
        struct Entry: Decodable {
            let id: String
            let label: String
            let detail: String
            let sealed: Bool
        }
        let scope: [Entry]
        let exclusions: [String]
        let passphraseWarning: String
        let conflictRule: String
    }

    private static func loadFixtures() throws -> Fixtures {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/AppCoreTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/apps/macos
            .deletingLastPathComponent()  // …/apps
            .deletingLastPathComponent()  // repo root
        let url = repoRoot.appendingPathComponent("packages/contract/src/sync.fixtures.json")
        return try JSONDecoder().decode(Fixtures.self, from: try Data(contentsOf: url))
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately, so a missing file is one clear failure rather
        // than a cascade in which none of the tests below tested anything.
        XCTAssertFalse(try Self.loadFixtures().scope.isEmpty)
    }

    func testTheSheetNamesExactlyWhatTheContractUploads() throws {
        let fixtures = try Self.loadFixtures()
        XCTAssertEqual(SyncScope.all.map(\.id), fixtures.scope.map(\.id))
    }

    func testEveryRowSaysTheSameThingOnBothSides() throws {
        for (mine, theirs) in zip(SyncScope.all, try Self.loadFixtures().scope) {
            XCTAssertEqual(mine.label, theirs.label, "label drift on \(mine.id)")
            XCTAssertEqual(mine.detail, theirs.detail, "detail drift on \(mine.id)")
            XCTAssertEqual(mine.sealed, theirs.sealed, "sealed flag drift on \(mine.id)")
        }
    }

    func testOnlyTheProviderKeysAreMarkedSealed() {
        // The sheet says "sealed on this Mac" only where it is true. Marking a
        // plaintext field sealed is a false reassurance about key material,
        // which is worse than no reassurance.
        XCTAssertEqual(SyncScope.all.filter(\.sealed).map(\.id), ["providerKeys"])
    }

    func testEveryRowHasASentenceUnderIt() {
        for entry in SyncScope.all {
            XCTAssertFalse(entry.label.trimmingCharacters(in: .whitespaces).isEmpty)
            // A disclosure row with a blank detail discloses nothing.
            XCTAssertGreaterThan(entry.detail.count, 20, "\(entry.id) has no real sentence")
            XCTAssertTrue(entry.detail.hasSuffix("."), "\(entry.id) is not a sentence")
        }
    }

    func testTheExclusionsAndTheWarningMatchTheContract() throws {
        let fixtures = try Self.loadFixtures()
        XCTAssertEqual(SyncScope.exclusions, fixtures.exclusions)
        XCTAssertEqual(SyncScope.passphraseWarning, fixtures.passphraseWarning)
        XCTAssertEqual(SyncScope.conflictRule, fixtures.conflictRule)
    }

    func testTheWarningStatesThePriceOfTheDesign() {
        // The passphrase cannot be reset, and that is a consequence of choosing
        // a key the server cannot derive. It is stated before the user commits
        // rather than discovered when they need it.
        XCTAssertTrue(SyncScope.passphraseWarning.contains("cannot be reset"))
        XCTAssertTrue(SyncScope.passphraseWarning.contains("enter your keys again"))
    }

    func testTheConflictRuleIsStatedInWordsAPersonCanRead() {
        // The brief asks for a STATED rule, not a particular one.
        XCTAssertTrue(SyncScope.conflictRule.contains("field by field"))
        XCTAssertTrue(SyncScope.conflictRule.contains("sorts first"))
    }

    func testEveryPlainFieldIdIsADisclosedField() {
        let disclosed = Set(SyncScope.all.map(\.id))
        for id in SyncScope.plainFieldIds {
            XCTAssertTrue(disclosed.contains(id), "\(id) is uploaded but the sheet never names it")
        }
    }
}
