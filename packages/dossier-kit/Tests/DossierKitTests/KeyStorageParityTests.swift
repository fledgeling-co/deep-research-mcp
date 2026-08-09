import XCTest
@testable import DossierKit

/// The Swift mirror of a closed set, pinned to the TypeScript that produces it.
///
/// CP §6.10: TypeScript on each side passes while the shapes silently diverge,
/// because each side is internally consistent. `packages/contract` is the shared
/// package for the two TypeScript apps; `DossierKit` is the Swift half of it and
/// the compiler cannot see across that boundary. So this suite reads the token
/// of record — `packages/contract/src/budget.ts` — and asserts the two lists
/// agree.
///
/// It was written because they did not. `keyStorageStateSchema` grew a fourth
/// state, `synced`, when `DOS-cloud-sync` shipped sealed keys; this enum kept
/// three, and nothing failed until a phone tried to decode `GET /v1/budgets`.
/// A missing case in a `Decodable` enum does not degrade — it fails the whole
/// response, so one synced key would have emptied the entire spend screen.
final class KeyStorageParityTests: XCTestCase {

    private static func contractSource(_ file: String) throws -> String {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        return try String(
            contentsOf: repoRoot.appendingPathComponent("packages/contract/src/\(file)"),
            encoding: .utf8
        )
    }

    /// Pulls the members out of `z.enum([...])` for a named schema.
    private static func enumMembers(of schema: String, in source: String) -> [String]? {
        guard let declaration = source.range(of: "export const \(schema) = z.enum(") else {
            return nil
        }
        let rest = source[declaration.upperBound...]
        guard let close = rest.range(of: ")") else { return nil }
        return rest[..<close.lowerBound]
            .split(whereSeparator: { "[],".contains($0) })
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " '\"\n")) }
            .filter { !$0.isEmpty }
    }

    /// The text between a named exported function's `{` and the next `}` at the
    /// start of a line — enough to read a `switch` out of it.
    private static func functionBody(of name: String, in source: String) -> String? {
        guard let declaration = source.range(of: "export function \(name)(") else { return nil }
        let rest = source[declaration.upperBound...]
        guard let close = rest.range(of: "\n}") else { return nil }
        return String(rest[..<close.lowerBound])
    }

    func testKeyStorageStatesMatchTheContract() throws {
        let source = try Self.contractSource("budget.ts")
        guard let declared = Self.enumMembers(of: "keyStorageStateSchema", in: source) else {
            return XCTFail("keyStorageStateSchema is no longer a z.enum this test can read")
        }
        // The count is asserted first: a parser that silently matched nothing
        // would otherwise agree with an empty Swift enum and report a pass.
        XCTAssertEqual(declared.count, 4, "read \(declared) from budget.ts")
        XCTAssertEqual(Set(KeyStorageState.allCases.map(\.rawValue)), Set(declared))
    }

    func testEveryContractStateDecodes() throws {
        let source = try Self.contractSource("budget.ts")
        let declared = try XCTUnwrap(Self.enumMembers(of: "keyStorageStateSchema", in: source))
        for state in declared {
            XCTAssertNoThrow(
                try JSONDecoder().decode(KeyStorageState.self, from: Data("\"\(state)\"".utf8)),
                "the wire can carry \(state) and Swift cannot read it"
            )
        }
    }

    /// The negative control. A decoder that accepted anything would pass the two
    /// tests above without checking anything.
    func testAnUnknownStateStillFails() {
        XCTAssertThrowsError(
            try JSONDecoder().decode(KeyStorageState.self, from: Data("\"held-in-orbit\"".utf8))
        )
    }

    /// Adding `synced` must not have moved money. On a LOCAL run a key of any
    /// kind means the user's own provider account pays; only `absent` plus an
    /// entitlement on a CLOUD run reaches the credit balance.
    func testASyncedKeyStillPaysFromTheKey() {
        XCTAssertEqual(Funding.source(for: .synced, execution: .local, entitled: true), .key)
        XCTAssertEqual(Funding.source(for: .synced, execution: .local, entitled: false), .key)
        XCTAssertEqual(Funding.source(for: .absent, execution: .cloud, entitled: true), .credits)
    }

    /// A sealed key is not a cloud key, and the contract and the mirror have to
    /// agree about that or a phone will offer a run the server refuses.
    func testASealedKeyIsNotReachableFromTheCloud() {
        XCTAssertFalse(Funding.isReachable(.synced, from: .cloud))
        XCTAssertTrue(Funding.isReachable(.heldInCloud, from: .cloud))
    }

    /// The labels are pinned to the contract's own strings, not just to each
    /// other.
    ///
    /// The label is where this distinction is actually made to a person, and a
    /// mirror that drifted on the WORDS while agreeing on the CASES would still
    /// tell somebody their sealed key was available for cloud runs. Read out of
    /// `keyLocationLabel`'s switch rather than restated here, so a change on
    /// either side fails this.
    func testLocationLabelsMatchTheContract() throws {
        let source = try Self.contractSource("budget.ts")
        guard let body = Self.functionBody(of: "keyLocationLabel", in: source) else {
            return XCTFail("keyLocationLabel is no longer a switch this test can read")
        }
        var found = 0
        for state in KeyStorageState.allCases {
            let marker = "case '\(state.rawValue)':"
            guard let start = body.range(of: marker),
                  let quote = body[start.upperBound...].range(of: "return '") ,
                  let close = body[quote.upperBound...].range(of: "'")
            else {
                return XCTFail("no label found for \(state.rawValue)")
            }
            let declared = String(body[quote.upperBound..<close.lowerBound])
            XCTAssertEqual(state.locationLabel, declared, "label for \(state.rawValue)")
            found += 1
        }
        // A parser that matched nothing would agree with every label silently.
        XCTAssertEqual(found, KeyStorageState.allCases.count)
    }
}
