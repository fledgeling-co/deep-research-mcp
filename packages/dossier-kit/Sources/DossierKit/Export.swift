import Foundation

/// Exporting a report from a device — the Swift half of
/// `packages/contract/src/export.ts`.
///
/// **Offline is a property of this type, not a mode it checks for.** The brief
/// asks that export work offline for reports already on device, and the way to
/// guarantee that is to have no network in the signature: `ReportExport.write`
/// takes content the caller already holds and writes files. There is no
/// `URLSession` here, so there is no code path that could quietly depend on
/// reachability.
///
/// The zip lives on the web side and only there, deliberately. "Export the
/// files" and "email me the archive" are different promises: the second needs a
/// network by definition, so it is a call to
/// `POST /api/reports/<slug>/email` rather than an archive built on the phone.
/// The four chips in the iOS mock's Export card are the first; the fifth,
/// `Zip by email`, is the second.
///
/// Pinned to the TypeScript side by `packages/contract/src/export.fixtures.json`.
/// A drift on either side fails the other side's suite — the mechanism that
/// caught a real 86-vs-87 divergence in `DOS-keys-budgets`.

// MARK: - The bundle's vocabulary

public enum BundleEntry: String, CaseIterable, Sendable {
    case html
    case source
    case distilled
    case sources

    /// The filename inside the bundle. Identical to `bundleEntryFilename`.
    public var filename: String {
        switch self {
        case .html: return "report.html"
        case .source: return "source.md"
        case .distilled: return "distilled.md"
        case .sources: return "sources.md"
        }
    }

    /// What a Files-app save should declare this as, so a third-party editor
    /// opens it rather than treating it as an opaque blob.
    ///
    /// Uniform type identifiers rather than `UTType` values: this package is
    /// platform-neutral and `UniformTypeIdentifiers` is not available
    /// everywhere it builds. The host converts.
    public var typeIdentifier: String {
        switch self {
        case .html: return "public.html"
        case .source, .distilled, .sources: return "net.daringfireball.markdown"
        }
    }
}

public enum ReportExport {

    /// The slug alphabet, mirroring `isBundleSlug`.
    ///
    /// A slug reaches a filename here, so its shape is asserted rather than
    /// assumed — the same reason the TypeScript side asserts it despite the
    /// minting function living in a third module.
    public static func isBundleSlug(_ value: String) -> Bool {
        guard value.count == 22 else { return false }
        return value.unicodeScalars.allSatisfy { scalar in
            (scalar >= "A" && scalar <= "Z")
                || (scalar >= "a" && scalar <= "z")
                || (scalar >= "0" && scalar <= "9")
                || scalar == "_"
                || scalar == "-"
        }
    }

    public enum ExportError: Error, Equatable {
        /// The slug did not pass the guard. Thrown rather than sanitised, so an
        /// upstream bug surfaces here instead of being hidden by a corrected
        /// filename — the stance `bundleDirectory` and `downloadFilename` both take.
        case malformedSlug(String)
    }

    public static func directory(for slug: String) throws -> String {
        guard isBundleSlug(slug) else { throw ExportError.malformedSlug(slug) }
        return "dossier-\(slug)"
    }

    public static func archiveFilename(for slug: String) throws -> String {
        try directory(for: slug) + ".zip"
    }

    public static func entryPath(_ entry: BundleEntry, for slug: String) throws -> String {
        try directory(for: slug) + "/" + entry.filename
    }

    // MARK: - Writing, with no network in sight

    /// A report as it exists on device: the three stored artifacts plus what the
    /// registry is rendered from.
    public struct LocalReport: Sendable, Equatable {
        public let slug: String
        public let title: String
        public let summary: String
        public let publishedAt: Date
        public let domainCount: Int
        public let sourceCount: Int
        public let panel: [String]
        public let citationsCheckedAt: Date?
        public let sources: [RegistrySource]
        public let url: String
        /// Bytes, not strings. A stored artifact goes out as the publisher
        /// uploaded it; decoding and re-encoding it would normalise a BOM and
        /// silently change the file a user is putting in their repo.
        public let html: Data
        public let source: Data
        public let distilled: Data

        public init(
            slug: String,
            title: String,
            summary: String,
            publishedAt: Date,
            domainCount: Int,
            sourceCount: Int,
            panel: [String],
            citationsCheckedAt: Date?,
            sources: [RegistrySource],
            url: String,
            html: Data,
            source: Data,
            distilled: Data
        ) {
            self.slug = slug
            self.title = title
            self.summary = summary
            self.publishedAt = publishedAt
            self.domainCount = domainCount
            self.sourceCount = sourceCount
            self.panel = panel
            self.citationsCheckedAt = citationsCheckedAt
            self.sources = sources
            self.url = url
            self.html = html
            self.source = source
            self.distilled = distilled
        }
    }

    /// The bytes for one entry. Pure — the host decides where they go, which is
    /// what lets the same function serve a Files-app export, a share sheet and
    /// a test.
    public static func bytes(of entry: BundleEntry, in report: LocalReport) -> Data {
        switch entry {
        case .html: return report.html
        case .source: return report.source
        case .distilled: return report.distilled
        case .sources: return Data(sourceRegistry(for: report).utf8)
        }
    }

    /// Write all four files into `directory`, returning the URLs written.
    ///
    /// Creates a `dossier-<slug>` folder inside the chosen directory for the
    /// same reason the archive nests: four loose files in a user's Documents
    /// folder is not an export, it is a mess.
    @discardableResult
    public static func write(_ report: LocalReport, into directory: URL) throws -> [URL] {
        let folder = directory.appendingPathComponent(try Self.directory(for: report.slug))
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        var written: [URL] = []
        for entry in BundleEntry.allCases {
            let url = folder.appendingPathComponent(entry.filename)
            try bytes(of: entry, in: report).write(to: url, options: .atomic)
            written.append(url)
        }
        return written
    }

    // MARK: - The source registry

    /// `Codable` rather than `Decodable`: `DOS-macos-reports` persists a
    /// report's metadata beside its bundle so the Mac can list and re-export it
    /// offline, and that sidecar has to be written as well as read. Declaring a
    /// second source type on the macOS side to gain an encoder would be a second
    /// vocabulary for one thing, which is the cost the device-model arbitration
    /// in `ORCHESTRATOR.md` records.
    public struct RegistrySource: Sendable, Equatable, Codable {
        public let n: Int
        public let label: String
        public let kind: String
        public let live: Bool

        public init(n: Int, label: String, kind: String, live: Bool) {
            self.n = n
            self.label = label
            self.kind = kind
            self.live = live
        }
    }

    /// Carried verbatim from the published page and DESIGN.md §9. A registry
    /// outlives the page it was exported from, and a reader holding the file
    /// and not the page has only this line telling them what "Live" is worth.
    public static let liveCaveat =
        "\u{201C}Live\u{201D} means the URL resolves \u{2014} not that the source supports the claim."

    public static let corroborationNote =
        "Support is counted in independent registrable domains, never in how many backends agreed."

    private static let monthsLong = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ]
    private static let monthsShort = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]

    private static var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        // swiftlint:disable:next force_unwrapping
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt
        return calendar
    }

    /// Formatted from an explicit table rather than a `DateFormatter`.
    ///
    /// The TypeScript twin does the same, and for the same reason: ICU's locale
    /// data is versioned independently in each runtime, so `en_GB` long-form is
    /// a string that can move under an OS update. A table cannot.
    public static func longDateUTC(_ date: Date) -> String {
        let parts = utc.dateComponents([.day, .month, .year], from: date)
        let month = monthsLong[max(1, parts.month ?? 1) - 1]
        return "\(parts.day ?? 1) \(month) \(parts.year ?? 1970)"
    }

    public static func shortDateUTC(_ date: Date) -> String {
        let parts = utc.dateComponents([.day, .month, .year], from: date)
        let month = monthsShort[max(1, parts.month ?? 1) - 1]
        return "\(parts.day ?? 1) \(month) \(parts.year ?? 1970)"
    }

    /// Collapse ASCII whitespace and escape the two characters that would break
    /// a markdown table row.
    ///
    /// "Whitespace" is the six ASCII characters and nothing else, matching the
    /// TypeScript side exactly. Swift's `isWhitespace` and JavaScript's `\s`
    /// disagree about U+00A0 and U+2028, and a definition the two runtimes
    /// disagree about cannot be pinned by a fixture — so a non-breaking space
    /// inside a source label survives verbatim on both sides.
    public static func registryCell(_ text: String) -> String {
        var collapsed = ""
        var pendingSpace = false
        for character in text {
            if character == " " || character == "\t" || character == "\n"
                || character == "\r" || character == "\u{0C}" || character == "\u{0B}" {
                if !collapsed.isEmpty { pendingSpace = true }
                continue
            }
            if pendingSpace {
                collapsed.append(" ")
                pendingSpace = false
            }
            if character == "\\" {
                collapsed.append("\\\\")
            } else if character == "|" {
                collapsed.append("\\|")
            } else {
                collapsed.append(character)
            }
        }
        return collapsed
    }

    private static func citationNumeral(_ n: Int) -> String {
        let text = String(n)
        return text.count >= 2 ? text : String(repeating: "0", count: 2 - text.count) + text
    }

    /// The fourth file, byte-identical to `renderSourceRegistry`.
    ///
    /// Deterministic: no clock, no locale, `\n` line endings, trailing newline.
    /// A user who exports the same report from the phone and from the web and
    /// gets two different registries has been told two different things about
    /// one body of evidence.
    public static func sourceRegistry(for report: LocalReport) -> String {
        var lines: [String] = []

        lines.append("# Sources \u{2014} " + registryCell(report.title))
        lines.append("")
        lines.append(registryCell(report.summary))
        lines.append("")
        lines.append("- Report: \(report.url)")
        lines.append("- Published: \(longDateUTC(report.publishedAt))")
        // Domains BEFORE sources. DESIGN.md §9 — leading with the raw source
        // count invites the reading that rule exists to prevent.
        lines.append("- Independent domains: \(report.domainCount)")
        lines.append("- Sources: \(report.sourceCount)")
        let panel = report.panel.isEmpty
            ? "not recorded"
            : report.panel.map { registryCell($0) }.joined(separator: ", ")
        lines.append("- Panel: \(panel)")
        lines.append("")
        lines.append(corroborationNote)
        if let checked = report.citationsCheckedAt {
            lines.append("Every citation was dereferenced on \(shortDateUTC(checked)).")
        }
        lines.append(liveCaveat)
        lines.append("")

        if report.sources.isEmpty {
            // A sentence, never an empty table: a header with no rows reads as a
            // rendering failure rather than a fact about the report.
            lines.append("No source registry was published with this report.")
            lines.append("")
            return lines.joined(separator: "\n")
        }

        lines.append("| # | Source | Kind | Resolves |")
        lines.append("|---|---|---|---|")
        for source in report.sources {
            let resolves = source.live ? "Live" : "Not checked"
            lines.append(
                "| \(citationNumeral(source.n)) | \(registryCell(source.label)) "
                    + "| \(registryCell(source.kind)) | \(resolves) |"
            )
        }
        lines.append("")
        return lines.joined(separator: "\n")
    }
}
