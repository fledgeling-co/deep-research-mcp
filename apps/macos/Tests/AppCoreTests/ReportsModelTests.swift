import XCTest
import DossierKit
@testable import AppCore

/// The list's acceptance criterion is that no row is ever a bare filename. That
/// is a claim about every render path, so it is asserted against the one
/// function every path goes through.
final class ReportsModelTests: XCTestCase {

    private func stored(
        _ slug: String = "AbCdEfGhIjKlMnOpQrStUv",
        title: String = "Vector DB memory claims, vendor by vendor",
        summary: String = "Five vendors publish memory figures at 10M vectors.",
        domains: Int = 23,
        published: Double = 1_754_611_200,
        url: String? = "https://dossier.fledgeling.app/r/abc"
    ) -> StoredReport {
        StoredReport(
            slug: slug, title: title, summary: summary,
            publishedAt: Date(timeIntervalSince1970: published),
            domainCount: domains, sourceCount: 41, url: url
        )
    }

    private func listing(_ reports: [StoredReport], skipped: Int = 0) -> ReportLibrary.Listing {
        ReportLibrary.Listing(reports: reports, skipped: skipped)
    }

    // MARK: - unloaded is not empty

    func testUnloadedIsNotEmpty() {
        XCTAssertEqual(ReportsModel.unloaded.state, .unloaded)
        XCTAssertFalse(ReportsModel.unloaded.hasLoaded)

        let read = ReportsModel(listing: .none)
        XCTAssertEqual(read.state, .empty)
        XCTAssertTrue(read.hasLoaded, "an empty library HAS been read; the two are different claims")
    }

    func testNothingReadableButSomethingSkippedIsNotAnEmptyLibrary() {
        let model = ReportsModel(listing: listing([], skipped: 2))
        XCTAssertEqual(model.state, .unreadable("2 reports on this Mac could not be read."))
        // "No reports yet" here would be contradicted by the files on disk.
        XCTAssertNotEqual(model.state, .empty)
    }

    func testOneSkippedReportIsSingular() {
        XCTAssertEqual(ReportsModel.skippedNotice(1), "1 report on this Mac could not be read.")
    }

    // MARK: - No bare rows, on any path

    func testABlankTitleAndSummaryOnDiskStillRenderWords() {
        let model = ReportsModel(listing: listing([stored(title: "   ", summary: "")]))
        let row = try? XCTUnwrap(model.rows.first)
        XCTAssertEqual(row?.title, ReportsModel.untitled)
        XCTAssertEqual(row?.summary, ReportsModel.noSummary)
        XCTAssertFalse(model.hasBareRow)
    }

    func testHasBareRowIsFalseAcrossEveryState() {
        let states: [ReportsModel] = [
            .unloaded,
            ReportsModel(listing: .none),
            ReportsModel(listing: listing([], skipped: 1)),
            ReportsModel(listing: listing([stored(), stored("ZzYyXxWwVvUuTtSsRrQqPp", title: "", summary: "  ")])),
        ]
        for model in states {
            XCTAssertFalse(model.hasBareRow, "a row is never a bare filename, in \(model.state)")
        }
    }

    func testTheRowCarriesTitleSummaryDomainsAndDate() throws {
        let model = ReportsModel(listing: listing([stored()]))
        let row = try XCTUnwrap(model.rows.first)
        XCTAssertEqual(row.title, "Vector DB memory claims, vendor by vendor")
        XCTAssertEqual(row.summary, "Five vendors publish memory figures at 10M vectors.")
        XCTAssertEqual(row.domains, "23 domains")
        // The year is carried, where the mock's own column shows a bare `8 Aug`.
        // Every date in the mock is the same year, so it does not say what a
        // cross-year row looks like — and `8 Aug` on a report from last August is
        // a real ambiguity rather than a tidier pixel. This is the engine's
        // formatter, unmodified.
        XCTAssertEqual(row.date, "8 Aug 2025")
        XCTAssertTrue(row.canCopyURL)
    }

    func testTheDateComesFromTheEnginesOwnFormatter() {
        // Not a DateFormatter: ICU's locale data is versioned independently in
        // each runtime, so a long-form string can move under an OS update. The
        // Mac, the phone and the exported registry must agree.
        let date = Date(timeIntervalSince1970: 1_754_611_200)
        let model = ReportsModel(listing: listing([stored(published: 1_754_611_200)]))
        XCTAssertEqual(model.rows.first?.date, ReportExport.shortDateUTC(date))
    }

    func testDomainsIsSingularAtOneAndCountsDomainsNotSources() {
        XCTAssertEqual(ReportsModel.domains(1), "1 domain")
        XCTAssertEqual(ReportsModel.domains(0), "0 domains")
        let model = ReportsModel(listing: listing([stored(domains: 1)]))
        XCTAssertEqual(model.rows.first?.domains, "1 domain")
    }

    // MARK: - The URL guard reaches the row

    func testARejectedURLDisablesCopyRatherThanHidingTheRow() {
        let model = ReportsModel(listing: listing([stored(url: "javascript:alert(1)")]))
        XCTAssertEqual(model.rows.count, 1, "dimmed and disabled, never hidden")
        XCTAssertFalse(model.rows[0].canCopyURL)
    }

    // MARK: - On device

    func testAReportNotOnDeviceStillLists() {
        let model = ReportsModel(listing: listing([stored()]), onDevice: { _ in false })
        XCTAssertEqual(model.rows.count, 1)
        XCTAssertFalse(model.rows[0].isOnDevice)
    }

    // MARK: - Offline is additive, not a state

    func testOfflineDoesNotReplaceTheList() {
        let model = ReportsModel(listing: listing([stored()]), isOffline: true)
        XCTAssertTrue(model.isOffline)
        XCTAssertEqual(model.rows.count, 1, "a report on this device is readable either way")
    }

    // MARK: - The accent budget

    func testTheEmptyListSpendsExactlyOneFilledRed() {
        let budget = ReportsModel(listing: .none).accentBudget
        XCTAssertEqual(budget.filledRedMoments, [ReportsModel.emptyAction])
        XCTAssertTrue(budget.isFullySpent)
        XCTAssertTrue(budget.isWithinBudget)
    }

    func testAPopulatedListSpendsNoFilledRedAtAll() {
        for model in [
            ReportsModel(listing: listing([stored()])),
            ReportsModel.unloaded,
            ReportsModel(listing: listing([], skipped: 1)),
        ] {
            XCTAssertTrue(model.accentBudget.filledRedMoments.isEmpty)
            XCTAssertTrue(model.accentBudget.isWithinBudget)
        }
    }

    // MARK: - What the model cannot describe

    func testTheModelCarriesNoProgressAndNoTerminalBlock() {
        // Asserted by construction. A report is a finished thing; the dark block
        // and the pulsing dot depict a run executing, and DESIGN.md's own
        // self-critique names that block as the most likely thing to metastasise.
        let mirror = Mirror(reflecting: ReportsModel(listing: listing([stored()]).self))
        let names = mirror.children.compactMap(\.label)
        XCTAssertEqual(Set(names), ["state", "isOffline"])
    }
}
