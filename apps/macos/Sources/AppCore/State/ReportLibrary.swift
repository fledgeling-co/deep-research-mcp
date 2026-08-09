import Foundation
import DossierKit

/// Reports already on this device, and the read side of the library that holds
/// them.
///
/// **The report store is merged, and it is merged on the web.** `apps/web` owns
/// the Blob store, the `Report` collection, the availability rule and the three
/// download routes, and `spec-DOS-exports` §7 records that a second reports
/// surface is the thing not to build. So this is not a reports service. It is a
/// reader over the artifact `ReportExport.write` already produces:
///
/// ```
/// ~/.dossier/reports/
/// ├── dossier-<slug>/          the four bundle entries, unchanged
/// └── dossier-<slug>.json      the metadata sidecar
/// ```
///
/// **The sidecar sits beside the bundle rather than inside it.**
/// `BundleEntry.allCases` is pinned to TypeScript by `export.fixtures.json` and
/// the web builds its zip from the same four names; a fifth file inside the
/// folder would either break that fixture or make this Mac's folder disagree
/// with the archive a user downloads.
///
/// **There is no `URLSession` here and no host to point one at.** The brief asks
/// that a report already on device stay readable offline, and the way to
/// guarantee that is to have no network in the type — the stance `ReportExport`
/// takes and states in its own doc comment. Offline is a property, not a mode
/// this code checks for.
///
/// **And there is no write API.** Not a disabled one: absent. `ReportPublisher`
/// in `DossierRunLifecycle` writes; this is `StatusReader` / `StatusWriter`
/// again, and for the same reason.

// MARK: - What a report is, once it is on device

/// The Swift half of `packages/app-mcp/src/reports.ts`'s `reportSchema`, which
/// is itself `apps/web`'s `PublicReport` plus the URL its route adds.
///
/// Deliberately the same shape rather than a new one: the Mac's stored report,
/// the agent's tool result and the published page all describe one thing, and
/// the device-model arbitration in `ORCHESTRATOR.md` is the record of what a
/// second vocabulary costs in this repo.
public struct StoredReport: Equatable, Sendable, Identifiable, Codable {
    public let slug: String
    /// The AI-generated title. Never rendered blank — `ReportsModel` states a
    /// fallback rather than showing a row with no words.
    public let title: String
    public let summary: String
    public let publishedAt: Date
    /// Domains before sources, as `sourceRegistry` orders them: leading with the
    /// raw source count invites the reading DESIGN.md §9 exists to prevent.
    public let domainCount: Int
    public let sourceCount: Int
    public let panel: [String]
    public let citationsCheckedAt: Date?
    public let sources: [ReportExport.RegistrySource]

    /// The public `/r/<slug>` URL, **or nil when the stored value did not pass
    /// the scheme guard**.
    ///
    /// `DOS-app-mcp` found `z.string().url()` accepting `javascript:alert(1)`
    /// for a value handed to a human to click. This one goes to a human's
    /// clipboard, so it is checked on the way out of the file rather than at the
    /// call site: nil here means the `Copy URL` control renders visible and
    /// disabled with the reason stated, which is DESIGN.md §7's discipline for
    /// an unavailable runner applied to an unavailable action. The report itself
    /// stays perfectly readable.
    public let url: String?

    public var id: String { slug }

    public init(
        slug: String,
        title: String,
        summary: String,
        publishedAt: Date,
        domainCount: Int,
        sourceCount: Int,
        panel: [String] = [],
        citationsCheckedAt: Date? = nil,
        sources: [ReportExport.RegistrySource] = [],
        url: String? = nil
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
        self.url = ReportURL.sanitised(url)
    }

    /// Decoded field by field so a sidecar written by an older build still
    /// decodes, and so the URL guard runs on the way in.
    ///
    /// The synthesised decoder would throw on the first missing key, and a throw
    /// costs the whole report: `ReportLibrary.list()` skips what it cannot
    /// decode, so a field added later would make a readable report vanish from
    /// the list. `StatusSnapshot.Run` takes the same stance for the same reason.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = try c.decode(String.self, forKey: .slug)
        title = try c.decode(String.self, forKey: .title)
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        publishedAt = try c.decode(Date.self, forKey: .publishedAt)
        domainCount = try c.decodeIfPresent(Int.self, forKey: .domainCount) ?? 0
        sourceCount = try c.decodeIfPresent(Int.self, forKey: .sourceCount) ?? 0
        panel = try c.decodeIfPresent([String].self, forKey: .panel) ?? []
        citationsCheckedAt = try c.decodeIfPresent(Date.self, forKey: .citationsCheckedAt)
        sources = try c.decodeIfPresent([ReportExport.RegistrySource].self, forKey: .sources) ?? []
        url = ReportURL.sanitised(try c.decodeIfPresent(String.self, forKey: .url))
    }
}

/// The scheme guard, in one place so no call site has to remember it.
public enum ReportURL {
    /// The ceiling `packages/app-mcp`'s `httpUrlSchema` sets.
    public static let maxLength = 2048

    /// Nil unless `value` is an `http`/`https` URL within the length ceiling.
    ///
    /// Parsed with `URLComponents` rather than by prefix match: `URL(string:)`
    /// accepts a good deal that has no scheme at all, and a prefix test on
    /// `"https"` passes `"https:evil"` — which is not what it looks like.
    public static func sanitised(_ value: String?) -> String? {
        guard let value, !value.isEmpty, value.count <= maxLength else { return nil }
        guard let scheme = URLComponents(string: value)?.scheme?.lowercased() else { return nil }
        guard scheme == "http" || scheme == "https" else { return nil }
        // A scheme with no host is `https:` followed by a path, which resolves
        // nowhere and is not what a reader expects from a Copy URL button.
        guard let host = URLComponents(string: value)?.host, !host.isEmpty else { return nil }
        return value
    }
}

// MARK: - The library

public struct ReportLibrary: Sendable {
    public let root: URL

    public init(paths: ShellPaths = .default()) {
        self.root = paths.reportsDirectory
    }

    public init(root: URL) {
        self.root = root
    }

    public enum LibraryError: Error, Equatable {
        /// The slug did not pass `ReportExport.isBundleSlug`. Thrown rather than
        /// sanitised — a corrected filename hides the upstream bug, which is the
        /// stance `ReportExport.directory(for:)` already takes.
        case malformedSlug(String)
        /// The bundle directory is not on this device.
        case notOnDevice(String)
        case unreadable(String)
    }

    // MARK: Paths

    /// `<root>/dossier-<slug>` — the same folder name the phone and the web use,
    /// computed by the merged engine rather than rebuilt here.
    public func bundleDirectory(for slug: String) throws -> URL {
        root.appendingPathComponent(try ReportExport.directory(for: slug), isDirectory: true)
    }

    /// `<root>/dossier-<slug>.json`.
    public func sidecar(for slug: String) throws -> URL {
        root.appendingPathComponent(try ReportExport.directory(for: slug) + ".json", isDirectory: false)
    }

    public func entry(_ entry: BundleEntry, for slug: String) throws -> URL {
        try bundleDirectory(for: slug).appendingPathComponent(entry.filename, isDirectory: false)
    }

    // MARK: Reading

    /// What `list()` found, including what it could not read.
    ///
    /// The skipped count is returned rather than logged: a sidecar that will not
    /// decode makes a report disappear, and a list that is silently shorter than
    /// the disk is indistinguishable from a user who has fewer reports than they
    /// remember. `ReportsModel` turns a non-zero count into a stated notice.
    public struct Listing: Equatable, Sendable {
        public let reports: [StoredReport]
        public let skipped: Int

        public init(reports: [StoredReport], skipped: Int) {
            self.reports = reports
            self.skipped = skipped
        }

        public static let none = Listing(reports: [], skipped: 0)
    }

    /// Every report on device, newest first.
    ///
    /// Total by design: nothing here throws. A missing directory is an empty
    /// library, which is the state a fresh Mac is genuinely in, and a bad file
    /// is one skipped report rather than a section that fails to render.
    public func list() -> Listing {
        let names: [String]
        do {
            names = try FileManager.default.contentsOfDirectory(atPath: root.path)
        } catch {
            return .none
        }

        var reports: [StoredReport] = []
        var skipped = 0
        let decoder = Self.decoder()

        for name in names where name.hasSuffix(".json") {
            let url = root.appendingPathComponent(name, isDirectory: false)
            guard let data = try? Data(contentsOf: url),
                  let report = try? decoder.decode(StoredReport.self, from: data),
                  ReportExport.isBundleSlug(report.slug),
                  // The filename and the slug inside must agree. They can only
                  // disagree if something wrote one report under another's name,
                  // and trusting the contents would then serve the wrong bundle.
                  name == (try? ReportExport.directory(for: report.slug)).map({ $0 + ".json" })
            else {
                skipped += 1
                continue
            }
            reports.append(report)
        }

        reports.sort { left, right in
            if left.publishedAt != right.publishedAt { return left.publishedAt > right.publishedAt }
            // A stable tiebreak, so two reports published in the same
            // millisecond do not swap places between two renders of one list.
            return left.slug < right.slug
        }
        return Listing(reports: reports, skipped: skipped)
    }

    public func stored(for slug: String) throws -> StoredReport {
        guard ReportExport.isBundleSlug(slug) else { throw LibraryError.malformedSlug(slug) }
        let url = try sidecar(for: slug)
        guard let data = try? Data(contentsOf: url) else { throw LibraryError.notOnDevice(slug) }
        do {
            return try Self.decoder().decode(StoredReport.self, from: data)
        } catch {
            throw LibraryError.unreadable(slug)
        }
    }

    /// True when the four bundle entries are all present.
    ///
    /// All four, not the directory: a half-written bundle would otherwise
    /// present as readable and then fail in the reader, which is the shape of
    /// bug that only appears after a crash mid-export.
    public func isOnDevice(_ slug: String) -> Bool {
        guard let directory = try? bundleDirectory(for: slug) else { return false }
        return BundleEntry.allCases.allSatisfy { entry in
            FileManager.default.fileExists(
                atPath: directory.appendingPathComponent(entry.filename).path
            )
        }
    }

    /// One entry's bytes, straight off disk.
    public func bytes(of entry: BundleEntry, for slug: String) throws -> Data {
        let url = try self.entry(entry, for: slug)
        guard let data = try? Data(contentsOf: url) else { throw LibraryError.notOnDevice(slug) }
        return data
    }

    /// Rehydrate the engine's own input type, so an export from here is the same
    /// call the phone and the web make.
    ///
    /// This is what "export actions call the merged engine rather than a second
    /// download path" means concretely: the reader's toolbar hands a
    /// `LocalReport` to `ReportExport`, and there is no other producer of bytes
    /// in this feature.
    public func localReport(for slug: String) throws -> ReportExport.LocalReport {
        let stored = try self.stored(for: slug)
        return ReportExport.LocalReport(
            slug: stored.slug,
            title: stored.title,
            summary: stored.summary,
            publishedAt: stored.publishedAt,
            domainCount: stored.domainCount,
            sourceCount: stored.sourceCount,
            panel: stored.panel,
            citationsCheckedAt: stored.citationsCheckedAt,
            sources: stored.sources,
            // The engine writes this into `sources.md` as `- Report: <url>`. A
            // report whose URL failed the guard says so in words rather than
            // exporting a line that points at nothing.
            url: stored.url ?? Self.unpublishedURLNote,
            html: (try? bytes(of: .html, for: slug)) ?? Data(),
            source: (try? bytes(of: .source, for: slug)) ?? Data(),
            distilled: (try? bytes(of: .distilled, for: slug)) ?? Data()
        )
    }

    public static let unpublishedURLNote = "not published"

    /// Milliseconds since the epoch, matching every other clock in the file
    /// contract (`status.json`, the journal) rather than introducing a third
    /// encoding of a date into `~/.dossier`.
    public static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return decoder
    }

    public static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }
}
