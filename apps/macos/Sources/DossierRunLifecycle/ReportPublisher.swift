import Foundation
import AppCore
import DossierKit

/// Writes a report into `~/.dossier/reports`.
///
/// **The counterpart of `StatusWriter`, and the same arrangement.** `AppCore`'s
/// `ReportLibrary` has no write API at all — not a disabled one, absent — so no
/// view can grow one, and a wedged or force-quit UI cannot damage a report a
/// user chose to keep. This type lives in the module that already owns writing
/// to `~/.dossier`, and the shell cannot import it.
///
/// **It adds no second download path.** The four bundle entries are written by
/// the merged `ReportExport.write`; this only chooses the directory and writes
/// the metadata sidecar beside it.
///
/// **Its caller is `DOS-run-host`**, the filed item that turns a settled run
/// into a landed report. Until that exists the library is populated by an export
/// the user already made, which is exactly the population the offline promise is
/// about — a report on this device stays readable whatever the network does.
public struct ReportPublisher: Sendable {
    private let root: URL

    public init(paths: ShellPaths = .default()) {
        self.root = paths.reportsDirectory
    }

    public init(root: URL) {
        self.root = root
    }

    public enum PublishError: Error, Equatable {
        case couldNotCreateDirectory(String)
        case couldNotWrite(String)
    }

    /// Write the bundle and its sidecar.
    ///
    /// Bundle first, sidecar second, and the order is load-bearing: the sidecar
    /// is what `list()` reads, so a crash between the two leaves a report that
    /// is invisible rather than one that is listed and then fails to open. An
    /// invisible report can be re-exported; a listed one that 404s teaches a
    /// user the product loses their work.
    @discardableResult
    public func publish(_ report: ReportExport.LocalReport) throws -> StoredReport {
        // The slug is checked BEFORE anything is created, and its error is
        // allowed to surface as itself. Wrapping it in `couldNotWrite` — which
        // is what the first version of this did, and what its test caught —
        // reports an upstream bug as a disk problem, and the two want opposite
        // responses. Nothing exists on disk when this throws.
        let folder = try ReportExport.directory(for: report.slug)

        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        } catch {
            throw PublishError.couldNotCreateDirectory(error.localizedDescription)
        }

        do {
            try ReportExport.write(report, into: root)
        } catch {
            throw PublishError.couldNotWrite(error.localizedDescription)
        }

        let stored = StoredReport(
            slug: report.slug,
            title: report.title,
            summary: report.summary,
            publishedAt: report.publishedAt,
            domainCount: report.domainCount,
            sourceCount: report.sourceCount,
            panel: report.panel,
            citationsCheckedAt: report.citationsCheckedAt,
            sources: report.sources,
            // `StoredReport`'s initialiser applies the scheme guard. A publisher
            // handing over a `javascript:` URL therefore stores nil rather than
            // being trusted, which is the same stance the decoder takes.
            url: report.url
        )

        do {
            let url = root.appendingPathComponent(folder + ".json", isDirectory: false)
            // `.atomic` for the same reason `StatusWriter` uses it: a reader
            // polling the directory must see the old sidecar or the new one,
            // never a torn document it would count as skipped.
            try ReportLibrary.encoder().encode(stored).write(to: url, options: .atomic)
        } catch {
            throw PublishError.couldNotWrite(error.localizedDescription)
        }

        return stored
    }
}
