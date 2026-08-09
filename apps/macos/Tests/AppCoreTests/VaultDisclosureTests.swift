import XCTest
import DossierKit
@testable import AppCore

/// The Mac's deposit disclosure must be the contract's deposit disclosure.
///
/// The Mac renders this list and the **server** enforces the version that goes
/// with it, so a Swift list that fell behind `VAULT_DISCLOSURE` in
/// `packages/contract/src/vault.ts` would show somebody four claims, take their
/// acknowledgement of a fifth, and pass every test in both languages.
///
/// It reads `packages/contract/src/vault.fixtures.json` — the same file
/// `vault.test.ts` pins the TypeScript side to — so the two lists are pinned to
/// each other rather than each to itself (CP §6.10). Same construction as
/// `SyncScopeTests`, for a payload that matters more.
final class VaultDisclosureTests: XCTestCase {

    private struct Fixtures: Decodable {
        struct Entry: Decodable {
            let label: String
            let detail: String
        }
        let disclosureVersion: Int
        let disclosure: [Entry]
        let vsSync: String
        let revokeNote: String
        let unconfiguredReason: String
    }

    private static func loadFixtures() throws -> Fixtures {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/AppCoreTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/apps/macos
            .deletingLastPathComponent()  // …/apps
            .deletingLastPathComponent()  // repo root
        let url = repoRoot.appendingPathComponent("packages/contract/src/vault.fixtures.json")
        return try JSONDecoder().decode(Fixtures.self, from: try Data(contentsOf: url))
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately, so a missing file is one clear failure rather
        // than a cascade in which none of the tests below tested anything.
        XCTAssertFalse(try Self.loadFixtures().disclosure.isEmpty)
    }

    func testTheSheetShowsExactlyWhatTheContractDiscloses() throws {
        let fixtures = try Self.loadFixtures()
        XCTAssertEqual(VaultDisclosure.all.count, fixtures.disclosure.count)
        for (mine, theirs) in zip(VaultDisclosure.all, fixtures.disclosure) {
            XCTAssertEqual(mine.label, theirs.label, "label drift")
            XCTAssertEqual(mine.detail, theirs.detail, "detail drift on \(mine.label)")
        }
    }

    /// A5's other half. The version this Mac acknowledges has to be the version
    /// whose text it rendered, or the acknowledgement records nothing.
    func testTheAcknowledgedVersionIsTheVersionOfTheTextShown() throws {
        XCTAssertEqual(VaultDisclosure.version, try Self.loadFixtures().disclosureVersion)
    }

    func testTheSentencesRenderedVerbatimAreTheContractSentences() throws {
        let fixtures = try Self.loadFixtures()
        XCTAssertEqual(VaultDisclosure.vsSync, fixtures.vsSync)
        XCTAssertEqual(VaultDisclosure.revokeNote, fixtures.revokeNote)
        XCTAssertEqual(VaultDisclosure.unconfiguredReason, fixtures.unconfiguredReason)
    }

    /// The uncomfortable sentence is the feature. A disclosure that led with the
    /// encryption and left this to be inferred would be the comfortable lie the
    /// whole item exists to avoid.
    func testTheFirstEntryIsTheOneNobodyWantsToWrite() {
        let first = VaultDisclosure.all[0]
        XCTAssertTrue(first.label.lowercased().contains("we can read"))
        let text = VaultDisclosure.all.map { "\($0.label) \($0.detail)" }.joined(separator: " ")
        XCTAssertTrue(text.lowercased().contains("running service"))
    }

    func testItSaysHowThisDiffersFromSync() {
        // Somebody who read the sync sheet has been told we cannot open their
        // keys. Without this sentence on this sheet, they have every reason to
        // carry that belief across.
        XCTAssertTrue(VaultDisclosure.vsSync.contains("Turning sync on never puts a key here."))
        XCTAssertNotEqual(VaultDisclosure.vsSync, SyncScope.passphraseWarning)
    }

    // MARK: - The three states stay three

    func testRevokedIsNotCollapsedIntoAbsent() {
        XCTAssertEqual(
            StatusSnapshot.VaultEntryState.wireCases.map(\.rawValue),
            ["absent", "held", "revoked"],
            "pinned to VAULT_ENTRY_STATES; collapsing revoked returns the row to a first-run reading"
        )
        XCTAssertNotEqual(
            StatusSnapshot.VaultEntryState.absent.title,
            StatusSnapshot.VaultEntryState.revoked.title
        )
    }

    func testAnUnknownStateIsStatedRatherThanGuessedAt() {
        let unknown = StatusSnapshot.VaultEntryState.unrecognised
        XCTAssertFalse(unknown.title.isEmpty)
        XCTAssertNotEqual(unknown.title, StatusSnapshot.VaultEntryState.absent.title)
        XCTAssertFalse(unknown.offersDeposit, "a second deposit of a key that may be held")
        XCTAssertFalse(unknown.offersRevoke)
    }

    func testOnlyAHeldKeyOffersRevokeAndOnlyANonHeldOneOffersDeposit() {
        for state in StatusSnapshot.VaultEntryState.wireCases {
            XCTAssertEqual(state.offersRevoke, state == .held, "revoke offered for \(state)")
            XCTAssertEqual(state.offersDeposit, state != .held, "deposit offered for \(state)")
        }
        for state in StatusSnapshot.VaultEntryState.allCases {
            XCTAssertFalse(
                state.offersRevoke && state.offersDeposit,
                "\(state) offers both, which is two controls for one row and one of them is a no-op"
            )
            XCTAssertFalse(state.title.isEmpty, "no chip for \(state)")
        }
    }
}
