import Foundation
import DossierKit

/// The report reader, decided.
///
/// DESIGN.md §4's reading layout: one left axis for eyebrow, title and prose;
/// the sources rail right; the left margin reserved for annotation marks. §2's
/// rule about the reading surface is stronger than the accent budget —
/// *proof-red never appears in the reading column of a report* — and here it
/// appears nowhere on the viewport at all, because the mock's toolbar draws two
/// ghost controls and no primary.
///
/// **Citation numerals are `--info`, which in Dossier means provenance and
/// nothing else.** Never a run status, never a success. The type below can only
/// describe a citation as a numeral; there is no tone, state or colour on it to
/// misuse.
public struct ReportReaderModel: Equatable, Sendable {

    public let slug: String
    /// The report's own title, set in the reading register at 25pt.
    public let title: String
    /// `8 August 2026 · panel of 5`.
    ///
    /// The mock writes `Technical · 8 August 2026 · panel of 5`. Nothing in the
    /// merged report vocabulary carries "Technical" — not `reportSchema`, not
    /// `LocalReport` — so the archetype is omitted rather than guessed at.
    public let eyebrow: String
    public let body: Body
    /// `Sources · 23 domains`.
    public let sourcesHeading: String
    public let sources: [SourceRow]
    /// `ReportExport.corroborationNote`, verbatim. Carried rather than restated:
    /// the exported registry says the same sentence, and two wordings of one
    /// rule is how a rule stops being one.
    public let corroborationNote: String
    /// `ReportExport.liveCaveat`, verbatim. A "Live" chip without it invites the
    /// reading that the source supports the claim.
    public let liveCaveat: String
    /// When every citation was dereferenced, or nil when nobody checked.
    public let citationsCheckedNote: String?
    /// The public URL, or nil when it failed the scheme guard.
    public let url: String?
    /// What `Download .md` will write.
    public let downloadFilename: String

    public enum Body: Equatable, Sendable {
        case prose([ReadingParagraph])
        /// Honest rather than blank. `apps/api` serves no report body, so a
        /// report this Mac does not hold has to be opened where it is published.
        case notOnDevice(String)
    }

    public struct SourceRow: Equatable, Sendable, Identifiable {
        /// `04` — two digits, the same padding `sourceRegistry` uses, so the
        /// rail and the exported file number one source the same way.
        public let numeral: String
        public let label: String
        /// `Live`, or the source's own kind, or `Not checked`.
        public let chip: String
        /// True only for `Live`, which is the one chip that takes `--ok`.
        public let isLive: Bool

        public var id: String { numeral + label }

        public init(numeral: String, label: String, chip: String, isLive: Bool) {
            self.numeral = numeral
            self.label = label
            self.chip = chip
            self.isLive = isLive
        }
    }

    public init(
        slug: String, title: String, eyebrow: String, body: Body,
        sourcesHeading: String, sources: [SourceRow],
        corroborationNote: String = ReportExport.corroborationNote,
        liveCaveat: String = ReportExport.liveCaveat,
        citationsCheckedNote: String? = nil,
        url: String? = nil, downloadFilename: String
    ) {
        self.slug = slug
        self.title = title
        self.eyebrow = eyebrow
        self.body = body
        self.sourcesHeading = sourcesHeading
        self.sources = sources
        self.corroborationNote = corroborationNote
        self.liveCaveat = liveCaveat
        self.citationsCheckedNote = citationsCheckedNote
        self.url = url
        self.downloadFilename = downloadFilename
    }

    /// Build from what is on device.
    ///
    /// `distilled` is the bundle's `distilled.md` — the same artifact the
    /// phone's `ReadableReport.cached` reads, so the two surfaces show one text
    /// rather than two renderings of one report.
    public init(report: StoredReport, distilled: Data?) {
        self.slug = report.slug
        self.title = ReportsModel.words(report.title, fallback: ReportsModel.untitled)
        self.eyebrow = Self.eyebrow(publishedAt: report.publishedAt, panel: report.panel)
        self.sourcesHeading = "Sources · " + ReportsModel.domains(report.domainCount)
        self.sources = report.sources.map(SourceRow.init)
        self.corroborationNote = ReportExport.corroborationNote
        self.liveCaveat = ReportExport.liveCaveat
        self.citationsCheckedNote = report.citationsCheckedAt.map {
            "Every citation was dereferenced on \(ReportExport.shortDateUTC($0))."
        }
        self.url = report.url
        self.downloadFilename = Self.downloadFilename(for: report.slug)

        let paragraphs = distilled.map { ReadingParagraph.parse(String(decoding: $0, as: UTF8.self)) } ?? []
        self.body = paragraphs.isEmpty ? .notOnDevice(Self.notOnDeviceNote) : .prose(paragraphs)
    }

    // MARK: - Copy

    public static let notOnDeviceNote =
        "This report has not been saved to this Mac. Open it at its published URL to read it, "
            + "or export it once and it stays readable offline."

    /// `dossier-<slug>-source.md`.
    ///
    /// Not the bundle's own `source.md`: four reports exported to one Downloads
    /// folder would be four files called `source.md`, three of which the system
    /// renames. The slug is validated by the merged engine on the way through,
    /// so a malformed one cannot reach a filename.
    public static func downloadFilename(for slug: String) -> String {
        guard let directory = try? ReportExport.directory(for: slug) else { return "report-source.md" }
        return directory + "-source.md"
    }

    static func eyebrow(publishedAt: Date, panel: [String]) -> String {
        let date = ReportExport.longDateUTC(publishedAt)
        guard !panel.isEmpty else { return date }
        return "\(date) · panel of \(panel.count)"
    }

    // MARK: - Derived

    public var isOnDevice: Bool {
        if case .prose = body { return true }
        return false
    }

    public var paragraphs: [ReadingParagraph] {
        if case let .prose(paragraphs) = body { return paragraphs }
        return []
    }

    /// **Zero.** Both toolbar controls are ghost, and the reading column carries
    /// no fill of any kind. This is asserted rather than described.
    public var accentBudget: AccentBudget { AccentBudget() }
}

public extension ReportReaderModel.SourceRow {
    /// The mock's rail: a live source shows `Live`; one that was not checked
    /// shows its own kind (`Primary · self`), falling back to the registry's own
    /// wording when the kind is blank.
    init(_ source: ReportExport.RegistrySource) {
        let kind = source.kind.trimmingCharacters(in: .whitespacesAndNewlines)
        self.init(
            numeral: ReportReaderModel.citationNumeral(source.n),
            label: source.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? "Source \(source.n)"
                : source.label,
            chip: source.live ? "Live" : (kind.isEmpty ? "Not checked" : kind),
            isLive: source.live
        )
    }
}

public extension ReportReaderModel {
    /// Two digits, matching `sourceRegistry`'s own padding.
    static func citationNumeral(_ n: Int) -> String {
        let text = String(n)
        return text.count >= 2 ? text : String(repeating: "0", count: 2 - text.count) + text
    }
}

// MARK: - The reading column

/// One paragraph, split into what is prose and what is a citation.
///
/// The split happens here rather than in the view so it can be driven by
/// `swift test` without rendering anything — and because a view that parsed its
/// own text would have to be re-parsed to be checked.
public struct ReadingParagraph: Equatable, Sendable, Identifiable {
    public enum Run: Equatable, Sendable {
        case text(String)
        /// A `[n]` marker. Carries a numeral and nothing else: no tone, no
        /// state, no colour, so it cannot become a run status painted in
        /// `--info`.
        case citation(Int)
    }

    public let index: Int
    public let runs: [Run]

    public var id: Int { index }

    public init(index: Int, runs: [Run]) {
        self.index = index
        self.runs = runs
    }

    /// The plain text, for an accessibility label and for tests.
    public var plainText: String {
        runs.map { run in
            switch run {
            case let .text(text): return text
            case let .citation(n): return "[\(n)]"
            }
        }.joined()
    }

    /// Split a markdown body into paragraphs on blank lines, then each paragraph
    /// into text and citations.
    public static func parse(_ markdown: String) -> [ReadingParagraph] {
        markdown
            .components(separatedBy: "\n\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .enumerated()
            .map { ReadingParagraph(index: $0.offset, runs: runs(in: $0.element)) }
    }

    /// A marker is `[` digits `]` and nothing else.
    ///
    /// `[abc]`, `[]`, `[12` and `[1 2]` are prose and survive verbatim — a report
    /// about array indexing or citation syntax must not have its own text eaten
    /// by the renderer. The digit run is bounded because a citation numeral in a
    /// report is at most a few hundred, and an unbounded parse of `[999999999999]`
    /// would overflow the `Int` it produces.
    static func runs(in paragraph: String) -> [Run] {
        var runs: [Run] = []
        var text = ""
        var index = paragraph.startIndex

        while index < paragraph.endIndex {
            guard paragraph[index] == "[" else {
                text.append(paragraph[index])
                index = paragraph.index(after: index)
                continue
            }

            var scan = paragraph.index(after: index)
            var digits = ""
            while scan < paragraph.endIndex, paragraph[scan].isASCII, paragraph[scan].isNumber,
                  digits.count < maxCitationDigits {
                digits.append(paragraph[scan])
                scan = paragraph.index(after: scan)
            }

            guard !digits.isEmpty, scan < paragraph.endIndex, paragraph[scan] == "]",
                  let n = Int(digits)
            else {
                text.append(paragraph[index])
                index = paragraph.index(after: index)
                continue
            }

            if !text.isEmpty {
                runs.append(.text(text))
                text = ""
            }
            runs.append(.citation(n))
            index = paragraph.index(after: scan)
        }

        if !text.isEmpty { runs.append(.text(text)) }
        return runs
    }

    static let maxCitationDigits = 4
}

// MARK: - Export, through the merged engine and nowhere else

/// The two toolbar actions' data.
///
/// **There is no second download path here.** Every byte comes from
/// `ReportExport.bytes(of:in:)`, which is the function the phone and the web's
/// download route also go through. The save panel lives at the app boundary, so
/// this is assertable in `swift test` without an AppKit window.
public struct ReportExporter: Sendable {
    private let library: ReportLibrary

    public init(library: ReportLibrary) {
        self.library = library
    }

    /// The source markdown, as the publisher uploaded it.
    public func markdown(for slug: String) throws -> Data {
        let report = try library.localReport(for: slug)
        return ReportExport.bytes(of: .source, in: report)
    }

    public func filename(for slug: String) -> String {
        ReportReaderModel.downloadFilename(for: slug)
    }

    /// Write the file the toolbar promised, into a directory the user chose.
    @discardableResult
    public func writeMarkdown(for slug: String, into directory: URL) throws -> URL {
        let url = directory.appendingPathComponent(filename(for: slug), isDirectory: false)
        try markdown(for: slug).write(to: url, options: .atomic)
        return url
    }
}
