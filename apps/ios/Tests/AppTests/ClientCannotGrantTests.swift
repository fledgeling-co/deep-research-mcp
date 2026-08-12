import XCTest
import DossierKit
@testable import Dossier

/// The phone cannot grant itself an entitlement, asserted over the source.
///
/// `EntitlementRecord` is the type the server's reconciler grants from. Before
/// this item, `StoreKitSubscriptions.purchase` returned one, which meant the
/// phone could construct the exact value that means "this subscription is real"
/// — and the only thing standing between that and a client-granted entitlement
/// was a comment asking nobody to do it.
///
/// The fix was to make it impossible to write rather than discouraged: nothing
/// on `SubscriptionPurchasing` produces one any more, so the app has no
/// expression that yields one. This test is what keeps that true, because the
/// type is still `public` in `dossier-kit` — the server-shaped surface is shared
/// with the Mac — so a future line *could* reintroduce it and every gate would
/// stay green.
///
/// **The scanner carries a negative control.** A predicate that matches nothing
/// and a source tree that is genuinely clean produce the same output, which is
/// this repo's own rule from `CLAUDE.md`: prove an instrument can produce both
/// answers before believing either.
final class ClientCannotGrantTests: XCTestCase {

    /// `apps/ios/Sources`, derived from this file's own location.
    ///
    /// Failing rather than skipping when it cannot be found: a source lint that
    /// silently checks nothing is worse than no lint, because it reports a pass.
    private func sourcesDirectory() throws -> URL {
        // .../apps/ios/Tests/AppTests/ClientCannotGrantTests.swift
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // AppTests
            .deletingLastPathComponent()   // Tests
            .deletingLastPathComponent()   // ios
            .appendingPathComponent("Sources")

        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: sources.path, isDirectory: &isDirectory),
              isDirectory.boolValue else {
            throw NSError(
                domain: "ClientCannotGrantTests", code: 1,
                userInfo: [NSLocalizedDescriptionKey:
                    "could not find apps/ios/Sources at \(sources.path) — this check ran over nothing"]
            )
        }
        return sources
    }

    private func swiftFiles(in directory: URL) -> [URL] {
        let enumerator = FileManager.default.enumerator(
            at: directory, includingPropertiesForKeys: nil
        )
        return (enumerator?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" }
    }

    /// Constructing an `EntitlementRecord` — the call, not a mention of the name.
    private static func constructions(in source: String) -> Int {
        source.components(separatedBy: "EntitlementRecord(").count - 1
    }

    func testNoFileInTheAppConstructsAnEntitlementRecord() throws {
        let sources = try sourcesDirectory()
        let files = swiftFiles(in: sources)

        // The scan reached something. Zero files and a clean tree look identical.
        XCTAssertGreaterThan(files.count, 10, "the scan found almost no source files; it checked nothing")

        var offenders: [String] = []
        for file in files {
            let text = try String(contentsOf: file, encoding: .utf8)
            if Self.constructions(in: text) > 0 {
                offenders.append(file.lastPathComponent)
            }
        }

        XCTAssertEqual(
            offenders, [],
            "these files construct an EntitlementRecord on the device. The phone does not "
                + "decide what it bought — it carries Apple's signed document to the server, "
                + "and renders the answer it gets back."
        )
    }

    /// The negative control. If this passes while the scanner is broken, the
    /// test above is worthless — so the matcher is shown to fire.
    func testTheScannerCanActuallyFail() {
        let offending = """
        func cheat() -> EntitlementRecord {
            EntitlementRecord(source: .apple, sourceKey: "x", planId: .monthly,
                              currentPeriodEnd: 0, graceUntil: nil, revokedAt: nil,
                              cancelAtPeriodEnd: false)
        }
        """
        XCTAssertEqual(Self.constructions(in: offending), 1)

        // And it does not fire on a mere mention, which is what makes the
        // assertion above survive the comments that explain it.
        XCTAssertEqual(Self.constructions(in: "// never build an EntitlementRecord here"), 0)
    }
}
