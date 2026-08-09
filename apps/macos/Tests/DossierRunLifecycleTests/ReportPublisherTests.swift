import XCTest
import AppCore
import DossierKit
@testable import DossierRunLifecycle

/// The writer and the reader are in different modules on purpose. These tests
/// drive them together, because the only claim worth making about a file
/// contract is that what one side writes the other side reads.
final class ReportPublisherTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-publish-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private let slug = "AbCdEfGhIjKlMnOpQrStUv"

    private func local(
        slug: String? = nil,
        url: String = "https://dossier.fledgeling.app/r/abc",
        distilled: String = "First paragraph.\n\nSecond paragraph."
    ) -> ReportExport.LocalReport {
        ReportExport.LocalReport(
            slug: slug ?? self.slug,
            title: "Vector DB memory claims, vendor by vendor",
            summary: "Five vendors publish memory figures at 10M vectors; two are corroborated.",
            publishedAt: Date(timeIntervalSince1970: 1_754_611_200),
            domainCount: 23,
            sourceCount: 41,
            panel: ["gemini", "claude", "codex"],
            citationsCheckedAt: Date(timeIntervalSince1970: 1_754_611_200),
            sources: [
                .init(n: 4, label: "Independent benchmark, ANN-benchmarks", kind: "benchmark", live: true),
                .init(n: 11, label: "Conference paper, VLDB 2025", kind: "paper", live: true),
            ],
            url: url,
            html: Data("<h1>report</h1>".utf8),
            source: Data("# source\n".utf8),
            distilled: Data(distilled.utf8)
        )
    }

    // MARK: - What one side writes, the other reads

    func testPublishingLandsAllFourEntriesAndASidecarTheLibraryCanRead() throws {
        try ReportPublisher(root: root).publish(local())

        let library = ReportLibrary(root: root)
        XCTAssertTrue(library.isOnDevice(slug))
        for entry in BundleEntry.allCases {
            XCTAssertEqual(
                try library.entry(entry, for: slug).lastPathComponent,
                entry.filename,
                "the filenames come from the merged engine, never rebuilt here"
            )
        }

        let listing = library.list()
        XCTAssertEqual(listing.skipped, 0)
        XCTAssertEqual(listing.reports.map(\.slug), [slug])
        XCTAssertEqual(listing.reports.first?.domainCount, 23)
        XCTAssertEqual(listing.reports.first?.url, "https://dossier.fledgeling.app/r/abc")
    }

    func testTheSidecarSitsBesideTheBundleAndNotInsideIt() throws {
        try ReportPublisher(root: root).publish(local())

        let directory = try ReportLibrary(root: root).bundleDirectory(for: slug)
        let inside = try FileManager.default.contentsOfDirectory(atPath: directory.path).sorted()
        XCTAssertEqual(
            inside,
            BundleEntry.allCases.map(\.filename).sorted(),
            "BundleEntry.allCases is fixture-pinned to TypeScript; a fifth file here "
                + "would make this Mac's folder disagree with the archive the web builds"
        )
        XCTAssertTrue(
            FileManager.default.fileExists(atPath: try ReportLibrary(root: root).sidecar(for: slug).path)
        )
    }

    func testSourcesMDIsTheEnginesOwnRendererByteForByte() throws {
        let report = local()
        try ReportPublisher(root: root).publish(report)

        let written = try ReportLibrary(root: root).bytes(of: .sources, for: slug)
        XCTAssertEqual(written, Data(ReportExport.sourceRegistry(for: report).utf8))
        // And it is the same registry the phone and the web render, which is what
        // stops one body of evidence being described two ways.
        let text = String(decoding: written, as: UTF8.self)
        XCTAssertTrue(text.contains(ReportExport.corroborationNote))
        XCTAssertTrue(text.contains(ReportExport.liveCaveat))
    }

    func testStoredArtifactsGoOutAsBytesRatherThanBeingReEncoded() throws {
        // A BOM survives. Decoding and re-encoding would normalise it and
        // silently change the file a user is putting in their repo.
        var html = Data([0xEF, 0xBB, 0xBF])
        html.append(Data("<h1>x</h1>".utf8))
        var report = local()
        report = ReportExport.LocalReport(
            slug: report.slug, title: report.title, summary: report.summary,
            publishedAt: report.publishedAt, domainCount: report.domainCount,
            sourceCount: report.sourceCount, panel: report.panel,
            citationsCheckedAt: report.citationsCheckedAt, sources: report.sources,
            url: report.url, html: html, source: report.source, distilled: report.distilled
        )
        try ReportPublisher(root: root).publish(report)
        XCTAssertEqual(try ReportLibrary(root: root).bytes(of: .html, for: slug), html)
    }

    // MARK: - Publishing twice

    func testRepublishingRefreshesRatherThanDuplicating() throws {
        let publisher = ReportPublisher(root: root)
        try publisher.publish(local(distilled: "Old."))
        try publisher.publish(local(distilled: "New."))

        let library = ReportLibrary(root: root)
        XCTAssertEqual(library.list().reports.count, 1)
        XCTAssertEqual(try library.bytes(of: .distilled, for: slug), Data("New.".utf8))
    }

    // MARK: - The guard holds on the write side too

    func testAHostileURLFromThePublisherIsStoredAsNil() throws {
        let stored = try ReportPublisher(root: root).publish(local(url: "javascript:alert(1)"))
        XCTAssertNil(stored.url, "a publisher is not trusted more than a file is")
        XCTAssertNil(try ReportLibrary(root: root).stored(for: slug).url)
    }

    func testAMalformedSlugThrowsRatherThanWritingSomewhereElse() {
        XCTAssertThrowsError(try ReportPublisher(root: root).publish(local(slug: "../../etc/passwd"))) {
            XCTAssertEqual($0 as? ReportExport.ExportError, .malformedSlug("../../etc/passwd"))
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("etc").path))
    }
}
