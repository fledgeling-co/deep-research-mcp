import XCTest
@testable import DossierKit

/// The Swift export must be the TypeScript export.
///
/// AC5 is that the registry rendered on the phone and the one rendered by the
/// web app are byte-identical. Byte-identical claimed in prose is a hope;
/// pinned to `export.fixtures.json` — the same file `export.test.ts` reads — it
/// is a property, and editing either implementation alone fails here.
final class ExportParityTests: XCTestCase {

    // MARK: - The shared fixture table

    private struct Fixtures: Decodable {
        struct BundleEntryCase: Decodable {
            let entry: String
            let filename: String
            let path: String
        }
        struct Bundle: Decodable {
            let slug: String
            let directory: String
            let filename: String
            let entries: [BundleEntryCase]
        }
        struct RegistryInput: Decodable {
            let slug: String
            let title: String
            let summary: String
            let publishedAt: String
            let domainCount: Int
            let sourceCount: Int
            let panel: [String]
            let citationsCheckedAt: String?
            let url: String
            let sources: [ReportExport.RegistrySource]
        }
        struct RegistryCase: Decodable {
            let name: String
            let input: RegistryInput
            let expected: [String]
        }
        let bundle: Bundle
        let badSlugs: [String]
        let registries: [RegistryCase]
    }

    /// Located from `#filePath`, for the same reason `LedgerTests` does: the
    /// file belongs to `packages/contract` and copying it here would create the
    /// second copy this whole approach exists to prevent.
    private static func loadFixtures() throws -> Fixtures {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/DossierKitTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/packages/dossier-kit
            .deletingLastPathComponent()  // …/packages
            .deletingLastPathComponent()  // repo root
        let data = try Data(
            contentsOf: repoRoot.appendingPathComponent("packages/contract/src/export.fixtures.json")
        )
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    /// Built per call rather than held in a static.
    ///
    /// `ISO8601DateFormatter` is not `Sendable`, and Swift 6 rejects a static
    /// one outright — correctly, since a shared formatter with mutable options
    /// is exactly the data race the check exists for.
    private static func parseISO(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: text)
    }

    private func report(from input: Fixtures.RegistryInput) throws -> ReportExport.LocalReport {
        let published = try XCTUnwrap(Self.parseISO(input.publishedAt), input.publishedAt)
        let checked = try input.citationsCheckedAt.map {
            try XCTUnwrap(Self.parseISO($0), $0)
        }
        return ReportExport.LocalReport(
            slug: input.slug,
            title: input.title,
            summary: input.summary,
            publishedAt: published,
            domainCount: input.domainCount,
            sourceCount: input.sourceCount,
            panel: input.panel,
            citationsCheckedAt: checked,
            sources: input.sources,
            url: input.url,
            html: Data("<!doctype html>".utf8),
            source: Data("# Source".utf8),
            distilled: Data("# Distilled".utf8)
        )
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately: if the file cannot be read, every parity test
        // below throws and the failure reads as many broken rules rather than
        // one missing path.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.registries.isEmpty)
        XCTAssertFalse(fixtures.bundle.entries.isEmpty)
        XCTAssertFalse(fixtures.badSlugs.isEmpty)
    }

    // MARK: - The bundle's names

    func testBundleNamesMatchTheContract() throws {
        let fixtures = try Self.loadFixtures()
        let slug = fixtures.bundle.slug
        XCTAssertEqual(try ReportExport.directory(for: slug), fixtures.bundle.directory)
        XCTAssertEqual(try ReportExport.archiveFilename(for: slug), fixtures.bundle.filename)

        // The four entries, in the contract's own order.
        XCTAssertEqual(
            BundleEntry.allCases.map(\.rawValue),
            fixtures.bundle.entries.map(\.entry)
        )
        for expected in fixtures.bundle.entries {
            let entry = try XCTUnwrap(BundleEntry(rawValue: expected.entry), expected.entry)
            XCTAssertEqual(entry.filename, expected.filename)
            XCTAssertEqual(try ReportExport.entryPath(entry, for: slug), expected.path)
        }
    }

    func testAMalformedSlugThrowsRatherThanBeingSanitised() throws {
        let fixtures = try Self.loadFixtures()
        for bad in fixtures.badSlugs {
            XCTAssertFalse(ReportExport.isBundleSlug(bad), bad)
            XCTAssertThrowsError(try ReportExport.directory(for: bad), bad) { error in
                XCTAssertEqual(error as? ReportExport.ExportError, .malformedSlug(bad))
            }
        }
        XCTAssertTrue(ReportExport.isBundleSlug(fixtures.bundle.slug))
    }

    // MARK: - The registry, byte for byte

    func testSourceRegistryMatchesTheTypeScriptRenderer() throws {
        let fixtures = try Self.loadFixtures()
        for testCase in fixtures.registries {
            let rendered = ReportExport.sourceRegistry(for: try report(from: testCase.input))
            XCTAssertEqual(rendered, testCase.expected.joined(separator: "\n"), testCase.name)
        }
    }

    func testEveryRegistryLeadsWithTheIndependentDomainCount() throws {
        // DESIGN.md §9: agreement is not corroboration. Asserted here as well as
        // in TypeScript, because a port is exactly where an ordering slips.
        let fixtures = try Self.loadFixtures()
        for testCase in fixtures.registries {
            let rendered = ReportExport.sourceRegistry(for: try report(from: testCase.input))
            let domains = try XCTUnwrap(rendered.range(of: "- Independent domains:"), testCase.name)
            let sources = try XCTUnwrap(rendered.range(of: "- Sources:"), testCase.name)
            XCTAssertTrue(domains.lowerBound < sources.lowerBound, testCase.name)
        }
    }

    func testEveryRegistryCarriesBothHonestySentences() throws {
        let fixtures = try Self.loadFixtures()
        for testCase in fixtures.registries {
            let rendered = ReportExport.sourceRegistry(for: try report(from: testCase.input))
            XCTAssertTrue(rendered.contains(ReportExport.liveCaveat), testCase.name)
            XCTAssertTrue(rendered.contains(ReportExport.corroborationNote), testCase.name)
        }
    }

    func testADereferenceDateIsClaimedOnlyWhenThereIsOne() throws {
        let fixtures = try Self.loadFixtures()
        let unchecked = try XCTUnwrap(
            fixtures.registries.first { $0.input.citationsCheckedAt == nil }
        )
        let rendered = ReportExport.sourceRegistry(for: try report(from: unchecked.input))
        XCTAssertFalse(rendered.contains("dereferenced"))
    }

    // MARK: - The primitives the renderer is built from

    func testDatesFormatInUTCFromATable() throws {
        // Parsed rather than written as epoch seconds. The first version of this
        // test carried hand-computed constants and they were six days out — a
        // magic number is not a fixture, it is an unverified claim.
        let instant = try XCTUnwrap(Self.parseISO("2026-08-08T09:15:00Z"))
        XCTAssertEqual(ReportExport.longDateUTC(instant), "8 August 2026")
        XCTAssertEqual(ReportExport.shortDateUTC(instant), "8 Aug 2026")

        XCTAssertEqual(
            ReportExport.longDateUTC(try XCTUnwrap(Self.parseISO("2026-01-01T00:00:00Z"))),
            "1 January 2026"
        )
        XCTAssertEqual(
            ReportExport.shortDateUTC(try XCTUnwrap(Self.parseISO("2026-12-31T23:59:59Z"))),
            "31 Dec 2026"
        )

        // Already the 9th in Auckland; the registry states one date whatever
        // machine rendered it.
        let late = try XCTUnwrap(Self.parseISO("2026-08-08T23:30:00Z"))
        XCTAssertEqual(ReportExport.longDateUTC(late), "8 August 2026")
    }

    func testRegistryCellEscapesAndCollapsesExactlyAsTypeScriptDoes() {
        XCTAssertEqual(ReportExport.registryCell("a|b"), "a\\|b")
        XCTAssertEqual(ReportExport.registryCell("a\\b"), "a\\\\b")
        XCTAssertEqual(ReportExport.registryCell("  a \t\n  b  "), "a b")
        // U+00A0 is not in the ASCII whitespace set, on either side.
        XCTAssertEqual(ReportExport.registryCell("4\u{00A0}GB"), "4\u{00A0}GB")
    }

    // MARK: - Offline

    func testWriteProducesFourFilesUnderOneDirectory() throws {
        let fixtures = try Self.loadFixtures()
        let testCase = try XCTUnwrap(fixtures.registries.first)
        let local = try report(from: testCase.input)

        let root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-export-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let written = try ReportExport.write(local, into: root)
        XCTAssertEqual(written.count, 4)

        let folder = root.appendingPathComponent(try ReportExport.directory(for: local.slug))
        let listed = try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
        XCTAssertEqual(listed, ["distilled.md", "report.html", "source.md", "sources.md"])

        // Byte for byte: a stored artifact goes out as the publisher uploaded it.
        XCTAssertEqual(
            try Data(contentsOf: folder.appendingPathComponent("report.html")),
            local.html
        )
        XCTAssertEqual(
            try String(contentsOf: folder.appendingPathComponent("sources.md"), encoding: .utf8),
            testCase.expected.joined(separator: "\n")
        )
    }

    func testEveryEntryDeclaresATypeAThirdPartyEditorUnderstands() {
        XCTAssertEqual(BundleEntry.html.typeIdentifier, "public.html")
        for entry in [BundleEntry.source, .distilled, .sources] {
            XCTAssertEqual(entry.typeIdentifier, "net.daringfireball.markdown")
        }
    }
}
