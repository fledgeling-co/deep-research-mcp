import XCTest
import DossierKit
@testable import AppCore

/// The reader's two claims that matter: the reading column carries no proof-red
/// and no fill of any kind, and every exported byte goes through the merged
/// engine rather than a second download path.
final class ReportReaderModelTests: XCTestCase {
    private let slug = "AbCdEfGhIjKlMnOpQrStUv"

    private func stored(
        panel: [String] = ["gemini", "claude", "codex", "cursor", "grok"],
        sources: [ReportExport.RegistrySource] = [
            .init(n: 4, label: "Independent benchmark, ANN-benchmarks", kind: "benchmark", live: true),
            .init(n: 7, label: "Vendor documentation", kind: "Primary · self", live: false),
            .init(n: 11, label: "Conference paper, VLDB 2025", kind: "paper", live: true),
        ],
        checked: Date? = Date(timeIntervalSince1970: 1_754_611_200),
        url: String? = "https://dossier.fledgeling.app/r/abc"
    ) -> StoredReport {
        StoredReport(
            slug: slug,
            title: "Vector DB memory claims, vendor by vendor",
            summary: "Five vendors publish memory figures at 10M vectors.",
            publishedAt: Date(timeIntervalSince1970: 1_754_611_200),
            domainCount: 23, sourceCount: 41, panel: panel,
            citationsCheckedAt: checked, sources: sources, url: url
        )
    }

    // MARK: - The citation split

    func testAParagraphSplitsIntoTextAndCitations() {
        let runs = ReadingParagraph.runs(in: "Only two appear outside the docs[4][11], and they disagree.")
        XCTAssertEqual(runs, [
            .text("Only two appear outside the docs"),
            .citation(4),
            .citation(11),
            .text(", and they disagree."),
        ])
    }

    func testACitationAtEitherEndSurvives() {
        XCTAssertEqual(ReadingParagraph.runs(in: "[1] leads."), [.citation(1), .text(" leads.")])
        XCTAssertEqual(ReadingParagraph.runs(in: "Trails [2]"), [.text("Trails "), .citation(2)])
        XCTAssertEqual(ReadingParagraph.runs(in: "[3]"), [.citation(3)])
    }

    func testBracketsThatAreNotCitationsStayProse() {
        // A report about array indexing or citation syntax must not have its own
        // text eaten by the renderer.
        for prose in ["[abc]", "[]", "arr[i]", "unclosed [12", "[1 2]", "[ 4 ]", "[-1]"] {
            XCTAssertEqual(
                ReadingParagraph.runs(in: prose), [.text(prose)],
                "\(prose) is prose, not a marker"
            )
        }
    }

    func testAnAbsurdlyLongDigitRunIsProseRatherThanAnOverflow() {
        let runs = ReadingParagraph.runs(in: "[999999999999]")
        XCTAssertEqual(runs, [.text("[999999999999]")])
    }

    func testPlainTextRoundTripsWhateverTheSplit() {
        for text in [
            "Only two appear outside the docs[4][11], and they disagree.",
            "arr[i] and [abc] and [7].",
            "[1][2][3]",
        ] {
            XCTAssertEqual(ReadingParagraph(index: 0, runs: ReadingParagraph.runs(in: text)).plainText, text)
        }
    }

    func testParagraphsSplitOnBlankLinesAndDropEmpties() {
        let parsed = ReadingParagraph.parse("One.\n\n\n  \n\nTwo[5].\n")
        XCTAssertEqual(parsed.count, 2)
        XCTAssertEqual(parsed[0].plainText, "One.")
        XCTAssertEqual(parsed[1].plainText, "Two[5].")
        XCTAssertEqual(parsed.map(\.index), [0, 1])
    }

    // MARK: - The eyebrow

    func testTheEyebrowIsDateAndPanel() {
        let model = ReportReaderModel(report: stored(), distilled: Data("Body.".utf8))
        XCTAssertEqual(model.eyebrow, "8 August 2025 · panel of 5")
    }

    func testAnEmptyPanelDegradesToTheDateAloneRatherThanPanelOfZero() {
        let model = ReportReaderModel(report: stored(panel: []), distilled: Data("Body.".utf8))
        XCTAssertEqual(model.eyebrow, "8 August 2025")
    }

    // MARK: - The sources rail

    func testALiveSourceTakesTheLiveChipAndAnUncheckedOneTakesItsKind() {
        let model = ReportReaderModel(report: stored(), distilled: Data("Body.".utf8))
        XCTAssertEqual(model.sources.map(\.chip), ["Live", "Primary · self", "Live"])
        XCTAssertEqual(model.sources.map(\.isLive), [true, false, true])
    }

    func testANumeralIsTwoDigitsAndMatchesTheExportedRegistry() {
        let model = ReportReaderModel(report: stored(), distilled: Data("Body.".utf8))
        XCTAssertEqual(model.sources.map(\.numeral), ["04", "07", "11"])
    }

    func testABlankKindFallsBackToTheRegistrysOwnWording() {
        let model = ReportReaderModel(
            report: stored(sources: [.init(n: 2, label: "A source", kind: "  ", live: false)]),
            distilled: Data("Body.".utf8)
        )
        XCTAssertEqual(model.sources.first?.chip, "Not checked")
    }

    func testABlankLabelStillNamesTheSource() {
        let model = ReportReaderModel(
            report: stored(sources: [.init(n: 9, label: "", kind: "paper", live: true)]),
            distilled: Data("Body.".utf8)
        )
        XCTAssertEqual(model.sources.first?.label, "Source 9")
    }

    func testTheTwoNotesAreTheEnginesOwnConstantsVerbatim() {
        let model = ReportReaderModel(report: stored(), distilled: Data("Body.".utf8))
        // Two wordings of one rule is how a rule stops being one.
        XCTAssertEqual(model.corroborationNote, ReportExport.corroborationNote)
        XCTAssertEqual(model.liveCaveat, ReportExport.liveCaveat)
        XCTAssertEqual(model.citationsCheckedNote, "Every citation was dereferenced on 8 Aug 2025.")
    }

    func testAnUncheckedReportCarriesNoDereferenceClaim() {
        let model = ReportReaderModel(report: stored(checked: nil), distilled: Data("Body.".utf8))
        XCTAssertNil(model.citationsCheckedNote)
    }

    // MARK: - Not on device

    func testAReportWithoutABundleSaysSoRatherThanRenderingBlank() {
        let model = ReportReaderModel(report: stored(), distilled: nil)
        XCTAssertEqual(model.body, .notOnDevice(ReportReaderModel.notOnDeviceNote))
        XCTAssertFalse(model.isOnDevice)
        XCTAssertTrue(model.paragraphs.isEmpty)
    }

    func testAnEmptyBundleFileIsAlsoNotOnDevice() {
        XCTAssertFalse(ReportReaderModel(report: stored(), distilled: Data("  \n\n ".utf8)).isOnDevice)
    }

    // MARK: - The accent budget

    func testTheReaderSpendsNoFilledRedAtAll() {
        for distilled in [Data("Body.".utf8), nil] {
            let model = ReportReaderModel(report: stored(), distilled: distilled)
            XCTAssertTrue(
                model.accentBudget.filledRedMoments.isEmpty,
                "both toolbar controls are ghost, and no proof-red enters the reading column"
            )
            XCTAssertTrue(model.accentBudget.isWithinBudget)
        }
    }

    // MARK: - Export goes through the merged engine

    func testDownloadReturnsExactlyWhatTheEngineWouldWrite() throws {
        let root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-export-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let library = ReportLibrary(root: root)
        try FileManager.default.createDirectory(
            at: try library.bundleDirectory(for: slug), withIntermediateDirectories: true
        )
        for entry in BundleEntry.allCases {
            try Data("\(entry.rawValue)!".utf8)
                .write(to: try library.entry(entry, for: slug))
        }
        try ReportLibrary.encoder().encode(stored()).write(to: try library.sidecar(for: slug))

        let exporter = ReportExporter(library: library)
        let local = try library.localReport(for: slug)
        XCTAssertEqual(
            try exporter.markdown(for: slug),
            ReportExport.bytes(of: .source, in: local),
            "there is no second download path; every byte comes from the engine"
        )
    }

    func testTheDownloadedFileIsNamedForItsReportRatherThanSourceMD() {
        // Four reports exported to one Downloads folder would otherwise be four
        // files called source.md, three of which the system renames.
        XCTAssertEqual(ReportReaderModel.downloadFilename(for: slug), "dossier-\(slug)-source.md")
    }

    func testAMalformedSlugCannotReachAFilename() {
        XCTAssertEqual(ReportReaderModel.downloadFilename(for: "../../etc/passwd"), "report-source.md")
        let library = ReportLibrary(root: URL(fileURLWithPath: "/tmp"))
        XCTAssertThrowsError(try ReportExporter(library: library).markdown(for: "../../etc/passwd"))
    }
}
