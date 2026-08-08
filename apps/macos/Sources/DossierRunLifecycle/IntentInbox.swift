import Foundation
import AppCore

/// Reads the intents the shell recorded, and consumes each exactly once.
///
/// The shell never performs an action; it writes an `Intent` file and this reads
/// it on the next tick. That indirection is what makes a wedged, confused or
/// force-quit window unable to damage work already in flight (`IntentWriter`'s
/// own doc comment, and the lifeline pattern the product brief names).
///
/// ## Exactly once, without a lock
///
/// The obvious implementation — process the file, then delete it — has a window:
/// a crash between the two replays the intent, and a replayed `startResearch`
/// starts a second run and spends twice.
///
/// So the run id is DERIVED from the intent id rather than generated. A replayed
/// intent resolves to a run that already exists and is a no-op, which makes the
/// operation idempotent by construction instead of by a lock nobody can see. The
/// delete then becomes a tidy-up whose failure costs nothing.
public struct IntentInbox: Sendable {
    private let paths: ShellPaths
    private let listDirectory: @Sendable (URL) -> [URL]
    private let readData: @Sendable (URL) throws -> Data
    private let remove: @Sendable (URL) -> Void

    public init(
        paths: ShellPaths = .default(),
        listDirectory: @escaping @Sendable (URL) -> [URL] = { url in
            (try? FileManager.default.contentsOfDirectory(at: url, includingPropertiesForKeys: nil)) ?? []
        },
        readData: @escaping @Sendable (URL) throws -> Data = { try Data(contentsOf: $0) },
        remove: @escaping @Sendable (URL) -> Void = { try? FileManager.default.removeItem(at: $0) }
    ) {
        self.paths = paths
        self.listDirectory = listDirectory
        self.readData = readData
        self.remove = remove
    }

    public struct PendingIntent: Equatable, Sendable {
        public let intent: Intent
        public let url: URL
    }

    /// A run id for an intent. Deterministic, so replaying an intent cannot
    /// start a second run.
    ///
    /// The intent id is a UUID, whose hyphens are stripped because a run id
    /// becomes a path component and `RunStorePaths` only admits letters, digits,
    /// `_` and `-`. Truncated to keep the directory name readable in a terminal;
    /// 32 hex characters of UUID is far more than enough to be unique within one
    /// machine's run store.
    public static func runId(for intent: Intent) -> String {
        let cleaned = intent.id.filter { $0.isLetter || $0.isNumber }
        return "run_" + String(cleaned.prefix(32)).lowercased()
    }

    /// Every intent currently waiting, oldest first.
    ///
    /// Ordered by the timestamp in the FILENAME rather than by directory order,
    /// which is unspecified: two intents recorded a second apart must be applied
    /// in the order the person performed them, or a stop that arrived after a
    /// start could be applied before it.
    public func pending() -> [PendingIntent] {
        let decoder = JSONDecoder()
        let files = listDirectory(paths.intentsDirectory)
            .filter { $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }

        return files.compactMap { url in
            guard let data = try? readData(url),
                  let intent = try? decoder.decode(Intent.self, from: data) else {
                // An unreadable intent is dropped rather than retried for ever.
                // It is a file the shell wrote and could not be parsed, so no
                // number of ticks will change the outcome, and leaving it makes
                // every future tick pay to fail on it again.
                remove(url)
                return nil
            }
            guard intent.version <= Intent.currentVersion else { return nil }
            return PendingIntent(intent: intent, url: url)
        }
    }

    /// Removes a processed intent. Safe to call twice.
    ///
    /// Called AFTER the journal append that records the work, never before: the
    /// durable marker lands first, and a crash in the gap replays an intent that
    /// is idempotent anyway (CP §6.14).
    public func consume(_ pending: PendingIntent) {
        // Refuse to delete anything that is not inside the intents directory,
        // for the same reason `IntentWriter` refuses to write outside it.
        guard RunStoreBoundary.isWithinIntents(pending.url, paths: paths),
              !RunStoreBoundary.touchesRunStore(pending.url, paths: paths) else { return }
        remove(pending.url)
    }
}
