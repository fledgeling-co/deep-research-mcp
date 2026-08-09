import XCTest
import DossierKit
@testable import AppCore

/// The library is the shell's read side of the on-device report store. Every way
/// a sidecar can be wrong must cost one report rather than the section, and the
/// URL guard must hold on the way out of the file rather than at the call site.
final class ReportLibraryTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-reports-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    /// 22 characters from the slug alphabet, which is what `isBundleSlug` requires.
    private func slug(_ seed: String) -> String {
        let padded = (seed + String(repeating: "x", count: 22))
        return String(padded.prefix(22))
    }

    private func report(
        _ slug: String,
        title: String = "Vector DB memory claims, vendor by vendor",
        summary: String = "Five vendors publish memory figures at 10M vectors.",
        published: Double = 1_754_611_200_000,
        url: String? = "https://dossier.fledgeling.app/r/abc"
    ) -> StoredReport {
        StoredReport(
            slug: slug,
            title: title,
            summary: summary,
            publishedAt: Date(timeIntervalSince1970: published / 1000),
            domainCount: 23,
            sourceCount: 41,
            panel: ["gemini", "claude", "codex", "cursor", "grok"],
            citationsCheckedAt: Date(timeIntervalSince1970: 1_754_611_200),
            sources: [
                .init(n: 4, label: "Independent benchmark, ANN-benchmarks", kind: "benchmark", live: true),
                .init(n: 7, label: "Vendor documentation", kind: "Primary · self", live: false),
            ],
            url: url
        )
    }

    @discardableResult
    private func writeSidecar(_ report: StoredReport, named name: String? = nil) throws -> URL {
        let library = ReportLibrary(root: root)
        let url = try name.map { root.appendingPathComponent($0) } ?? library.sidecar(for: report.slug)
        try ReportLibrary.encoder().encode(report).write(to: url, options: .atomic)
        return url
    }

    private func writeBundle(_ slug: String, distilled: String = "One.\n\nTwo.") throws {
        let library = ReportLibrary(root: root)
        let directory = try library.bundleDirectory(for: slug)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        for entry in BundleEntry.allCases {
            let body = entry == .distilled ? distilled : "\(entry.rawValue) bytes"
            try Data(body.utf8).write(to: directory.appendingPathComponent(entry.filename))
        }
    }

    // MARK: - Round trip

    func testASidecarRoundTrips() throws {
        let original = report(slug("round"))
        try writeSidecar(original)
        let read = try ReportLibrary(root: root).stored(for: original.slug)
        XCTAssertEqual(read, original)
    }

    func testAnAbsentDirectoryIsAnEmptyLibraryRatherThanAFailure() {
        let library = ReportLibrary(root: root.appendingPathComponent("never-created"))
        XCTAssertEqual(library.list(), .none, "a fresh Mac has no reports; that is not an error")
    }

    func testTheListIsNewestFirst() throws {
        try writeSidecar(report(slug("older"), published: 1_000_000_000_000))
        try writeSidecar(report(slug("newer"), published: 2_000_000_000_000))
        try writeSidecar(report(slug("middle"), published: 1_500_000_000_000))

        let listing = ReportLibrary(root: root).list()
        XCTAssertEqual(listing.reports.map(\.slug), [slug("newer"), slug("middle"), slug("older")])
        XCTAssertEqual(listing.skipped, 0)
    }

    func testReportsPublishedInTheSameMillisecondKeepAStableOrder() throws {
        try writeSidecar(report(slug("bbb"), published: 5_000))
        try writeSidecar(report(slug("aaa"), published: 5_000))
        let first = ReportLibrary(root: root).list().reports.map(\.slug)
        let second = ReportLibrary(root: root).list().reports.map(\.slug)
        XCTAssertEqual(first, second, "two renders of one list must not swap rows")
        XCTAssertEqual(first, [slug("aaa"), slug("bbb")])
    }

    // MARK: - A bad file costs one report, never the section

    func testAMalformedSidecarIsSkippedAndCounted() throws {
        try writeSidecar(report(slug("good")))
        let bad = root.appendingPathComponent("dossier-\(slug("bad")).json")
        try Data("{ not json".utf8).write(to: bad)

        let listing = ReportLibrary(root: root).list()
        XCTAssertEqual(listing.reports.map(\.slug), [slug("good")])
        XCTAssertEqual(listing.skipped, 1, "a skipped report is stated, never silently dropped")
    }

    func testASidecarWhoseFilenameDisagreesWithItsSlugIsSkipped() throws {
        // Only something that wrote one report under another's name produces
        // this, and trusting the contents would serve the wrong bundle.
        try writeSidecar(report(slug("inner")), named: "dossier-\(slug("outer")).json")
        let listing = ReportLibrary(root: root).list()
        XCTAssertTrue(listing.reports.isEmpty)
        XCTAssertEqual(listing.skipped, 1)
    }

    func testASidecarMissingLaterFieldsStillDecodes() throws {
        // The synthesised decoder would throw on the first missing key, and a
        // throw makes a readable report vanish from the list.
        let minimal = """
        {"slug":"\(slug("min"))","title":"A title","publishedAt":1000}
        """
        try Data(minimal.utf8).write(to: root.appendingPathComponent("dossier-\(slug("min")).json"))

        let listing = ReportLibrary(root: root).list()
        XCTAssertEqual(listing.skipped, 0)
        XCTAssertEqual(listing.reports.first?.title, "A title")
        XCTAssertEqual(listing.reports.first?.domainCount, 0)
        XCTAssertEqual(listing.reports.first?.sources, [])
    }

    // MARK: - The URL guard (D4)

    func testOnlyHttpAndHttpsSurviveTheGuard() {
        for hostile in [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "data:text/html,<script>x</script>",
            "file:///etc/passwd",
            "not a url",
            "https:evil",          // a scheme with no host is not what it looks like
            "//dossier.example/r/x",
            "",
        ] {
            XCTAssertNil(ReportURL.sanitised(hostile), "\(hostile) must not reach a clipboard")
        }
        XCTAssertEqual(
            ReportURL.sanitised("https://dossier.fledgeling.app/r/abc"),
            "https://dossier.fledgeling.app/r/abc"
        )
        XCTAssertEqual(ReportURL.sanitised("http://localhost:3111/r/abc"), "http://localhost:3111/r/abc")
    }

    func testAnOverlongURLIsRejected() {
        let long = "https://example.com/" + String(repeating: "a", count: ReportURL.maxLength)
        XCTAssertNil(ReportURL.sanitised(long))
    }

    func testAReportWithAHostileURLIsStillReadable() throws {
        let stored = report(slug("hostile"), url: "javascript:alert(1)")
        XCTAssertNil(stored.url, "the guard runs in the initialiser, not only at the call site")
        try writeSidecar(stored)
        let read = try ReportLibrary(root: root).stored(for: stored.slug)
        XCTAssertNil(read.url)
        XCTAssertEqual(read.title, stored.title, "only the clipboard action goes, never the report")
    }

    func testTheGuardRunsWhenDecodingTooNotOnlyWhenConstructing() throws {
        let raw = """
        {"slug":"\(slug("dec"))","title":"T","summary":"S","publishedAt":1000,
         "url":"javascript:alert(1)"}
        """
        try Data(raw.utf8).write(to: root.appendingPathComponent("dossier-\(slug("dec")).json"))
        XCTAssertNil(ReportLibrary(root: root).list().reports.first?.url)
    }

    // MARK: - Slugs reach filenames, so they are asserted

    func testEveryPathBuilderThrowsOnAMalformedSlug() {
        let library = ReportLibrary(root: root)
        for bad in ["../../etc/passwd", "", "short", String(repeating: "a", count: 23), "has space!"] {
            XCTAssertThrowsError(try library.bundleDirectory(for: bad))
            XCTAssertThrowsError(try library.sidecar(for: bad))
            XCTAssertThrowsError(try library.entry(.source, for: bad))
            XCTAssertThrowsError(try library.stored(for: bad))
            XCTAssertFalse(library.isOnDevice(bad))
        }
    }

    func testTheBundleFolderNameComesFromTheMergedEngine() throws {
        let library = ReportLibrary(root: root)
        let s = slug("name")
        XCTAssertEqual(
            try library.bundleDirectory(for: s).lastPathComponent,
            try ReportExport.directory(for: s)
        )
        XCTAssertEqual(try library.sidecar(for: s).lastPathComponent, "dossier-\(s).json")
    }

    // MARK: - On device

    func testAHalfWrittenBundleDoesNotPresentAsOnDevice() throws {
        let s = slug("half")
        let directory = try ReportLibrary(root: root).bundleDirectory(for: s)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: directory.appendingPathComponent(BundleEntry.source.filename))

        XCTAssertFalse(
            ReportLibrary(root: root).isOnDevice(s),
            "a crash mid-export must not leave a report that reads as available and then fails"
        )
        try writeBundle(s)
        XCTAssertTrue(ReportLibrary(root: root).isOnDevice(s))
    }

    func testLocalReportRehydratesTheEnginesOwnInputType() throws {
        let stored = report(slug("hydrate"))
        try writeSidecar(stored)
        try writeBundle(stored.slug, distilled: "Body text.")

        let local = try ReportLibrary(root: root).localReport(for: stored.slug)
        XCTAssertEqual(local.slug, stored.slug)
        XCTAssertEqual(local.title, stored.title)
        XCTAssertEqual(local.sources, stored.sources)
        XCTAssertEqual(local.distilled, Data("Body text.".utf8))
        // The registry the engine renders from it is the same bytes the export
        // writes — one renderer, not two.
        XCTAssertTrue(ReportExport.sourceRegistry(for: local).contains("Independent domains: 23"))
    }

    func testARejectedURLBecomesAStatedNoteInTheRegistryRatherThanADeadLink() throws {
        let stored = report(slug("nourl"), url: "javascript:alert(1)")
        try writeSidecar(stored)
        try writeBundle(stored.slug)

        let local = try ReportLibrary(root: root).localReport(for: stored.slug)
        XCTAssertEqual(local.url, ReportLibrary.unpublishedURLNote)
        XCTAssertTrue(ReportExport.sourceRegistry(for: local).contains("- Report: not published"))
    }

    // MARK: - The boundary

    func testTheReportsDirectoryIsOutsideTheRunStore() {
        let paths = ShellPaths(root: URL(fileURLWithPath: "/tmp/dossier-boundary"))
        XCTAssertFalse(
            RunStoreBoundary.touchesRunStore(paths.reportsDirectory, paths: paths),
            "the library is a sibling of the run store, never inside it"
        )
        XCTAssertFalse(RunStoreBoundary.isWithinIntents(paths.reportsDirectory, paths: paths))
        XCTAssertEqual(paths.reportsDirectory.lastPathComponent, "reports")
    }

    func testTheLibraryHasNoWriteAPI() {
        // Asserted by construction: `ReportLibrary`'s surface is list/stored/
        // localReport/bytes/isOnDevice plus path builders, and this test exists
        // so that adding a `save` here has to delete a sentence that says why it
        // must not be. The writer is `ReportPublisher`, in the module that owns
        // writing to `~/.dossier`.
        let mirror = Mirror(reflecting: ReportLibrary(root: root))
        XCTAssertEqual(mirror.children.count, 1, "root, and nothing that could hold a network client")
    }
}
