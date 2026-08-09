import XCTest
@testable import AppCore

/// A status file written before a field existed must still be readable.
///
/// This is not a hypothetical. `StatusReader` degrades **any** decode failure to
/// `.empty`, so a single missing key does not cost that key — it blanks the runs,
/// the budgets, the fleet and the spend together. `DOS-ios-shell` found the
/// shipped version of this shape: `KeyStorageState` had three cases where the
/// schema had four, and a missing case in a `Decodable` enum throws, so one
/// synced key emptied the whole Spend tab for exactly the users who had turned
/// sync on.
///
/// The fix is four lines of `decodeIfPresent` and this suite is the pin on them.
final class StatusSnapshotCompatibilityTests: XCTestCase {

    private func decode(_ json: String) throws -> StatusSnapshot {
        try JSONDecoder().decode(StatusSnapshot.self, from: Data(json.utf8))
    }

    /// The exact shape every build before this feature wrote: no `runners` key.
    func testAStatusFileWithNoRunnersKeyKeepsItsBudgetsFleetAndSpend() throws {
        let snapshot = try decode(#"""
        {
          "version": 1,
          "updatedAt": 1700000000000,
          "online": true,
          "machine": { "id": "m1", "name": "Studio Mac", "keyed": true },
          "runs": [],
          "budgets": [
            { "id": "gemini", "provider": "Gemini", "spent": 6.2, "limit": 25, "period": "Aug" }
          ],
          "fleet": { "devices": [
            { "id": "d1", "name": "Loft MacBook Pro", "reachability": "reachable", "detail": "2 keys" }
          ] },
          "spendThisMonth": { "spent": 6.2, "limit": 25, "keyCount": 1 },
          "attention": []
        }
        """#)

        XCTAssertEqual(snapshot.runners, [], "an absent picker is empty, not a thrown decode")
        XCTAssertEqual(snapshot.budgets.count, 1, "the budgets must survive the missing key")
        XCTAssertEqual(snapshot.fleet.devices.count, 1)
        XCTAssertEqual(snapshot.spendThisMonth?.keyCount, 1)
        XCTAssertEqual(snapshot.machine.name, "Studio Mac")
    }

    /// The regression the tolerant decoder is really for: any field, not only the
    /// one this feature happened to add.
    func testAStatusFileMissingAttentionStillDecodes() throws {
        let snapshot = try decode(#"""
        { "version": 1, "updatedAt": 1, "online": false,
          "machine": { "id": "m1", "name": "Studio Mac", "keyed": false },
          "runs": [], "budgets": [], "fleet": { "devices": [] } }
        """#)
        XCTAssertEqual(snapshot.attention, [])
        XCTAssertFalse(snapshot.online, "a present field is still read")
    }

    // MARK: - DOS-macos-settings-wires: `account` and `vault`

    /// The shape every build before the Settings wires wrote: no `account` and
    /// no `vault`. That is every installed copy on the day this ships, so this
    /// is the ordinary case rather than the edge one.
    func testAStatusFileWithNoAccountOrVaultKeysKeepsEverythingElse() throws {
        let snapshot = try decode(#"""
        {
          "version": 1,
          "updatedAt": 1700000000000,
          "online": true,
          "machine": { "id": "m1", "name": "Studio Mac", "keyed": true },
          "runs": [],
          "budgets": [
            { "id": "gemini", "provider": "Gemini", "spent": 6.2, "limit": 25, "period": "Aug" }
          ],
          "fleet": { "devices": [
            { "id": "d1", "name": "Loft MacBook Pro", "reachability": "reachable", "detail": "2 keys" }
          ] },
          "spendThisMonth": { "spent": 6.2, "limit": 25, "keyCount": 1 },
          "attention": [],
          "runners": []
        }
        """#)

        XCTAssertNil(snapshot.account, "an absent account is unreported, not unlinked")
        XCTAssertEqual(snapshot.vault, .unreported)
        XCTAssertEqual(snapshot.budgets.count, 1, "the budgets must survive the missing keys")
        XCTAssertEqual(snapshot.fleet.devices.count, 1)
        XCTAssertEqual(snapshot.spendThisMonth?.keyCount, 1)
    }

    /// A vault block written by a newer host with a state this build does not
    /// know would throw on a plain `Decodable` enum — and `StatusReader`
    /// degrades any throw to `.empty`, so one unknown string would blank the
    /// budgets, the fleet and the spend. This is `DOS-ios-shell`'s bug, in the
    /// field this feature adds.
    func testAnUnknownVaultStateDoesNotBlankTheWholeSnapshot() throws {
        let snapshot = try decode(#"""
        {
          "version": 1, "updatedAt": 1, "online": true,
          "machine": { "id": "m1", "name": "Studio Mac", "keyed": true },
          "runs": [], "budgets": [], "fleet": { "devices": [] },
          "vault": { "entries": [
            { "id": "gemini", "provider": "Gemini", "state": "quarantined", "detail": "x" }
          ], "acceptingDeposits": true }
        }
        """#)
        XCTAssertEqual(snapshot.machine.name, "Studio Mac", "one unknown state emptied the snapshot")
        XCTAssertEqual(snapshot.vault.entries.map(\.state), [.unrecognised], "stated, not guessed at")
        XCTAssertEqual(snapshot.vault.acceptingDeposits, true, "the rest of the block still read")
    }

    /// `acceptingDeposits` absent means "not told", which the row must not draw
    /// as a refusal.
    func testAVaultBlockWithNoAcceptingFlagIsUnknownRatherThanRefusing() throws {
        let snapshot = try decode(#"""
        {
          "version": 1, "updatedAt": 1, "online": true,
          "machine": { "id": "m1", "name": "Studio Mac", "keyed": true },
          "runs": [], "budgets": [], "fleet": { "devices": [] },
          "vault": { "entries": [] }
        }
        """#)
        XCTAssertNil(snapshot.vault.acceptingDeposits)
        XCTAssertNil(snapshot.vault.unavailableReason)
    }

    func testAKnownVaultBlockDecodesInFull() throws {
        let snapshot = try decode(#"""
        {
          "version": 1, "updatedAt": 1, "online": true,
          "machine": { "id": "m1", "name": "Studio Mac", "keyed": true },
          "runs": [], "budgets": [], "fleet": { "devices": [] },
          "account": "owned-elsewhere",
          "vault": {
            "entries": [
              { "id": "gemini", "provider": "Gemini", "state": "held", "detail": "Held · last used 2 hours ago" },
              { "id": "openai", "provider": "OpenAI", "state": "revoked", "detail": "Revoked 12 Aug" }
            ],
            "acceptingDeposits": false,
            "unavailableReason": "no vault key configured"
          }
        }
        """#)
        XCTAssertEqual(snapshot.account, .ownedElsewhere, "the kebab-case wire spelling decodes")
        XCTAssertEqual(snapshot.vault.entries.map(\.state), [.held, .revoked])
        XCTAssertEqual(snapshot.vault.acceptingDeposits, false)
        XCTAssertEqual(snapshot.vault.unavailableReason, "no vault key configured")
    }

    /// Only the version is required. A document that does not say what it is
    /// cannot be read at all, and guessing is worse than refusing.
    func testAStatusFileWithOnlyAVersionDecodesToTheEmptyState() throws {
        let snapshot = try decode(#"{ "version": 1 }"#)
        XCTAssertEqual(snapshot.runs, [])
        XCTAssertEqual(snapshot.machine, .unknown)
        XCTAssertTrue(snapshot.online, "the default is online, as the initialiser says")
    }

    func testAStatusFileWithNoVersionIsRefusedRatherThanGuessedAt() {
        XCTAssertThrowsError(try decode(#"{ "runs": [] }"#))
    }

    // MARK: - The picker round-trips

    func testRunnerOptionsSurviveEncodingAndDecoding() throws {
        let original = StatusSnapshot(
            runners: [
                .init(id: "claudeOpus", label: "Claude", modelLine: "claude-opus-5 · effort high",
                      selectable: true, chipTitle: "Signed in", detail: "", tone: .ok),
                .init(id: "eve", label: "eve harness", modelLine: "vercel eve",
                      selectable: false, chipTitle: "Not installed",
                      detail: "`eve` is not on PATH", tone: .neutral),
            ]
        )
        let data = try JSONEncoder().encode(original)
        let round = try JSONDecoder().decode(StatusSnapshot.self, from: data)
        XCTAssertEqual(round.runners, original.runners)
    }

    /// Lenient for the reason `RunState` is: a tone this build does not know must
    /// not blank the whole snapshot on its way past.
    func testAnUnknownToneDecodesToNeutralRatherThanThrowing() throws {
        let snapshot = try decode(#"""
        { "version": 1, "runners": [
          { "id": "codex", "label": "Codex", "modelLine": "gpt-5.6-terra · effort high",
            "selectable": false, "chipTitle": "Rationed", "detail": "a state from a newer build",
            "tone": "amber" }
        ] }
        """#)
        XCTAssertEqual(snapshot.runners.first?.tone, .neutral)
        XCTAssertEqual(snapshot.runners.first?.detail, "a state from a newer build")
    }

    /// There is no error tone. `--error` beside `--proof` reads as a second red
    /// moment, and this is the one screen whose red is spent on `Start research`.
    func testTheresNoRedToneToReachFor() {
        XCTAssertEqual(
            Set(StatusSnapshot.RunnerOption.Tone.allCases.map(\.rawValue)),
            ["ok", "warning", "neutral"]
        )
    }
}
