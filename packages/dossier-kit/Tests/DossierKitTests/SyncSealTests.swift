import CryptoKit
import XCTest
@testable import DossierKit

/// The Swift seal must be the TypeScript seal.
///
/// This suite reads `packages/contract/src/sync.fixtures.json` — the file
/// `sync-crypto.test.ts` writes and asserts — so the two implementations are
/// pinned to each other rather than each to itself (CP §6.10).
///
/// It is the only thing in either language that proves a second Mac can open
/// what the first one sealed. Both suites pass in isolation whatever the AAD
/// encoding, the base64 variant or the tag position happen to be; only a shared
/// fixture catches a disagreement, and a disagreement here means a user who
/// turns on sync and finds their keys unreadable on the other machine.
final class SyncSealTests: XCTestCase {

    private struct Fixtures: Decodable {
        struct Case: Decodable {
            let name: String
            let plaintext: String
            let nonce: String
            let sealed: SealedSecret
        }
        let version: Int
        let kdf: String
        let passphrase: String
        let salt: String
        let iterations: Int
        let derivedKey: String
        let aad: String
        let cases: [Case]
    }

    /// Located from `#filePath`, matching `BudgetParityTests`: the file belongs
    /// to `packages/contract` and copying it here would create the second copy
    /// this approach exists to prevent.
    private static func loadFixtures() throws -> Fixtures {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/DossierKitTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/packages/dossier-kit
            .deletingLastPathComponent()  // …/packages
            .deletingLastPathComponent()  // repo root
        let url = repoRoot.appendingPathComponent("packages/contract/src/sync.fixtures.json")
        return try JSONDecoder().decode(Fixtures.self, from: try Data(contentsOf: url))
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately: if the file cannot be read, every parity test
        // below throws the same confusing error and none of them are testing
        // anything.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.cases.isEmpty)
        XCTAssertEqual(fixtures.version, SyncSeal.version)
        XCTAssertEqual(fixtures.kdf, SyncSeal.kdf)
    }

    // MARK: - Parity with TypeScript

    func testDerivesTheKeyTypeScriptDerived() throws {
        let fixtures = try Self.loadFixtures()
        let key = try SyncSeal.deriveKey(
            passphrase: fixtures.passphrase,
            saltB64u: fixtures.salt,
            iterations: fixtures.iterations
        )
        let raw = key.withUnsafeBytes { Data($0) }
        XCTAssertEqual(raw.base64urlEncodedString(), fixtures.derivedKey)
    }

    func testBuildsTheSameAdditionalData() throws {
        let fixtures = try Self.loadFixtures()
        let aad = SyncSeal.aad(
            version: fixtures.version,
            kdf: fixtures.kdf,
            iterations: fixtures.iterations,
            salt: fixtures.salt
        )
        XCTAssertEqual(String(data: aad, encoding: .utf8), fixtures.aad)
    }

    func testOpensEveryBoxTypeScriptSealed() throws {
        let fixtures = try Self.loadFixtures()
        let key = try SyncSeal.deriveKey(
            passphrase: fixtures.passphrase,
            saltB64u: fixtures.salt,
            iterations: fixtures.iterations
        )
        for row in fixtures.cases {
            XCTAssertEqual(
                SyncSeal.open(row.sealed, key: key),
                .opened(row.plaintext),
                "Swift could not open the box TypeScript sealed for: \(row.name)"
            )
        }
    }

    func testProducesByteIdenticalBoxes() throws {
        let fixtures = try Self.loadFixtures()
        let key = try SyncSeal.deriveKey(
            passphrase: fixtures.passphrase,
            saltB64u: fixtures.salt,
            iterations: fixtures.iterations
        )
        for row in fixtures.cases {
            let nonce = try XCTUnwrap(Data(base64urlEncoded: row.nonce))
            let produced = try SyncSeal.seal(
                row.plaintext,
                key: key,
                saltB64u: fixtures.salt,
                nonce: nonce,
                iterations: fixtures.iterations
            )
            XCTAssertEqual(produced, row.sealed, "Swift sealed \(row.name) differently")
        }
    }

    // MARK: - The refusals

    func testRefusesAWrongPassphrase() throws {
        let fixtures = try Self.loadFixtures()
        let wrong = try SyncSeal.deriveKey(
            passphrase: "not the passphrase",
            saltB64u: fixtures.salt,
            iterations: fixtures.iterations
        )
        for row in fixtures.cases {
            XCTAssertEqual(SyncSeal.open(row.sealed, key: wrong), .badKeyOrTampered)
        }
    }

    func testRefusesADowngradedIterationCount() throws {
        // The attack the AAD binding exists for: a hostile server hands back an
        // envelope claiming one iteration. Without the binding the client would
        // derive a trivially brute-forceable key having noticed nothing.
        let fixtures = try Self.loadFixtures()
        let key = try SyncSeal.deriveKey(
            passphrase: fixtures.passphrase,
            saltB64u: fixtures.salt,
            iterations: fixtures.iterations
        )
        let original = try XCTUnwrap(fixtures.cases.first)
        let downgraded = SealedSecret(
            v: original.sealed.v,
            kdf: original.sealed.kdf,
            iterations: 1,
            salt: original.sealed.salt,
            nonce: original.sealed.nonce,
            box: original.sealed.box
        )
        XCTAssertEqual(SyncSeal.open(downgraded, key: key), .badKeyOrTampered)
    }

    func testRefusesATamperedBox() throws {
        let fixtures = try Self.loadFixtures()
        let key = try SyncSeal.deriveKey(
            passphrase: fixtures.passphrase,
            saltB64u: fixtures.salt,
            iterations: fixtures.iterations
        )
        let original = try XCTUnwrap(fixtures.cases.first)
        var bytes = try XCTUnwrap(Data(base64urlEncoded: original.sealed.box))
        bytes[bytes.startIndex] ^= 0xFF
        let tampered = SealedSecret(
            v: original.sealed.v,
            kdf: original.sealed.kdf,
            iterations: original.sealed.iterations,
            salt: original.sealed.salt,
            nonce: original.sealed.nonce,
            box: bytes.base64urlEncodedString()
        )
        XCTAssertEqual(SyncSeal.open(tampered, key: key), .badKeyOrTampered)
    }

    func testRefusesAnUnknownVersionRatherThanGuessingTheLayout() throws {
        let fixtures = try Self.loadFixtures()
        let key = try SyncSeal.deriveKey(
            passphrase: fixtures.passphrase,
            saltB64u: fixtures.salt,
            iterations: fixtures.iterations
        )
        let original = try XCTUnwrap(fixtures.cases.first)
        let future = SealedSecret(
            v: 99,
            kdf: original.sealed.kdf,
            iterations: original.sealed.iterations,
            salt: original.sealed.salt,
            nonce: original.sealed.nonce,
            box: original.sealed.box
        )
        XCTAssertEqual(SyncSeal.open(future, key: key), .badKeyOrTampered)
    }

    func testRefusesAnEmptyPassphrase() {
        XCTAssertThrowsError(try SyncSeal.deriveKey(passphrase: "", saltB64u: SyncSeal.newSalt())) {
            XCTAssertEqual($0 as? SyncSeal.SealError, .emptyPassphrase)
        }
    }

    func testRefusesANonceOfTheWrongLength() throws {
        let key = try SyncSeal.deriveKey(passphrase: "pass", saltB64u: SyncSeal.newSalt(), iterations: 1_000)
        XCTAssertThrowsError(
            try SyncSeal.seal("x", key: key, saltB64u: SyncSeal.newSalt(), nonce: Data(count: 8), iterations: 1_000)
        ) {
            XCTAssertEqual($0 as? SyncSeal.SealError, .badNonceLength)
        }
    }

    // MARK: - Swift's own round trip

    func testRoundTripsWithAFreshNonceEachTime() throws {
        let salt = SyncSeal.newSalt()
        let key = try SyncSeal.deriveKey(passphrase: "a passphrase", saltB64u: salt, iterations: 1_000)
        let a = try SyncSeal.seal("sk-proj-secret", key: key, saltB64u: salt, iterations: 1_000)
        let b = try SyncSeal.seal("sk-proj-secret", key: key, saltB64u: salt, iterations: 1_000)

        // A deterministic box would leak that two devices hold the same key, and
        // a repeated GCM nonce is catastrophic rather than merely leaky.
        XCTAssertNotEqual(a.nonce, b.nonce)
        XCTAssertNotEqual(a.box, b.box)
        XCTAssertEqual(SyncSeal.open(a, key: key), .opened("sk-proj-secret"))
        XCTAssertEqual(SyncSeal.open(b, key: key), .opened("sk-proj-secret"))
    }

    func testASealedSecretSerialisesWithoutAPlaintextField() throws {
        let salt = SyncSeal.newSalt()
        let key = try SyncSeal.deriveKey(passphrase: "a passphrase", saltB64u: salt, iterations: 1_000)
        let sealed = try SyncSeal.seal("sk-proj-the-real-key", key: key, saltB64u: salt, iterations: 1_000)
        let json = try XCTUnwrap(String(data: try JSONEncoder().encode(sealed), encoding: .utf8))

        // The type has no plaintext property, and this asserts the property
        // survives serialisation — which is where a type guarantee stops and a
        // literal check has to take over.
        XCTAssertFalse(json.contains("sk-proj"))
        XCTAssertFalse(json.contains("the-real-key"))
    }

    func testNewSaltIsThirtyTwoFreshBytes() throws {
        XCTAssertEqual(try XCTUnwrap(Data(base64urlEncoded: SyncSeal.newSalt())).count, 32)
        XCTAssertNotEqual(SyncSeal.newSalt(), SyncSeal.newSalt())
    }

    // MARK: - base64url

    func testBase64urlHandlesTheTwoCharactersThatDifferFromBase64() throws {
        // A decoder that treats base64url as base64 works on most inputs and
        // fails on the ones containing `-` or `_`, which is roughly one string
        // in sixteen — the worst possible failure distribution, because it
        // looks like a flaky user rather than a bug.
        let bytes = Data([0xFB, 0xEF, 0xBE, 0xFF, 0x00, 0x01])
        let encoded = bytes.base64urlEncodedString()
        XCTAssertFalse(encoded.contains("+"))
        XCTAssertFalse(encoded.contains("/"))
        XCTAssertFalse(encoded.contains("="))
        XCTAssertEqual(Data(base64urlEncoded: encoded), bytes)
    }

    func testBase64urlRejectsGarbage() {
        XCTAssertNil(Data(base64urlEncoded: "not valid base64!!"))
    }

    // MARK: - The merge, mirrored

    func testMergeTakesTheLaterEditPerField() {
        let a = SyncEnvelope(fields: [
            "appearance": VersionedValue(value: "dark", updatedAt: 100, deviceId: "dev_a"),
            "endpointUrl": VersionedValue(value: "https://one", updatedAt: 150, deviceId: "dev_a"),
        ])
        let b = SyncEnvelope(fields: [
            "appearance": VersionedValue(value: "light", updatedAt: 110, deviceId: "dev_b")
        ])

        XCTAssertEqual(a.merged(with: b).fields["appearance"]?.value, "light")
        // Per field, not per document: a document-level rule would drop
        // `endpointUrl` because b is newer overall.
        XCTAssertEqual(a.merged(with: b).fields["endpointUrl"]?.value, "https://one")
    }

    func testMergeIsCommutativeAndIdempotent() {
        let a = SyncEnvelope(fields: [
            "appearance": VersionedValue(value: "dark", updatedAt: 100, deviceId: "dev_a")
        ])
        let b = SyncEnvelope(fields: [
            "appearance": VersionedValue(value: "light", updatedAt: 110, deviceId: "dev_b"),
            "endpointUrl": VersionedValue(value: "https://two", updatedAt: 90, deviceId: "dev_b"),
        ])
        XCTAssertEqual(a.merged(with: b), b.merged(with: a))
        XCTAssertEqual(a.merged(with: b).merged(with: b), a.merged(with: b))
    }

    func testMergeBreaksASameMillisecondTieOnDeviceId() {
        // Not arrival order: that is a property of the network, so the same two
        // edits would produce different answers on two Macs.
        let zulu = SyncEnvelope(fields: [
            "appearance": VersionedValue(value: "zulu", updatedAt: 100, deviceId: "dev_zzz")
        ])
        let alpha = SyncEnvelope(fields: [
            "appearance": VersionedValue(value: "alpha", updatedAt: 100, deviceId: "dev_aaa")
        ])
        XCTAssertEqual(zulu.merged(with: alpha).fields["appearance"]?.value, "alpha")
        XCTAssertEqual(alpha.merged(with: zulu).fields["appearance"]?.value, "alpha")
    }

    func testMergeAgreesWithTheTypeScriptRuleOnSealedKeys() throws {
        let salt = SyncSeal.newSalt()
        let key = try SyncSeal.deriveKey(passphrase: "p", saltB64u: salt, iterations: 1_000)
        let older = SyncEnvelope(keys: [
            "gemini": SealedEntry(
                secret: try SyncSeal.seal("old", key: key, saltB64u: salt, iterations: 1_000),
                updatedAt: 100, deviceId: "dev_a"
            )
        ])
        let newer = SyncEnvelope(keys: [
            "gemini": SealedEntry(
                secret: try SyncSeal.seal("new", key: key, saltB64u: salt, iterations: 1_000),
                updatedAt: 101, deviceId: "dev_b"
            )
        ])
        let merged = older.merged(with: newer)
        XCTAssertEqual(SyncSeal.open(try XCTUnwrap(merged.keys["gemini"]).secret, key: key), .opened("new"))
        XCTAssertEqual(merged, newer.merged(with: older))
    }
}
