import Foundation

/// Where a widget extension reads the status file from.
///
/// A widget extension is a **separate process** with its own container. It
/// cannot read the app's `~/.dossier/status.json` through the app's sandbox, so
/// the file has to live somewhere both can reach — an App Group container.
///
/// **`containerURL(forSecurityApplicationGroupIdentifier:)` is not a test of
/// whether the group exists.** It returns a perfectly good-looking path —
/// `~/Library/Group Containers/<id>/` — for a group that was never provisioned
/// and that this process is not entitled to. Trusting it makes the fallback
/// below unreachable and points the widget at a directory nothing ever writes
/// to, which renders as a permanently empty widget with no error anywhere. That
/// was the first version of this file; the test that caught it is
/// `testTheFallbackPathIsTheShellsOwnAndNotAThirdInvention`.
///
/// So the rule is presence, not plausibility: take whichever candidate actually
/// holds a status file, and only fall back to the group container as the place a
/// provisioned app *would* write when neither does.
///
/// It never invents a third location and never writes anything. Reading is the
/// whole of this type's job: the UI must not be able to damage an in-flight run
/// (APPS-00's lifeline lesson), and a widget is the thinnest UI in the product.
public enum WidgetPaths {

    /// The group identifier both hosts declare. Provisioning it needs a Team ID,
    /// which the repo deliberately does not carry — see the deferred item.
    public static let appGroupIdentifier = "group.app.dossier"

    public static let statusFileName = "status.json"

    /// Every place the file could be, in preference order.
    public static func candidates(
        groupIdentifier: String = appGroupIdentifier,
        fileManager: FileManager = .default,
        homeDirectory: URL? = nil
    ) -> [URL] {
        var out: [URL] = []
        if let container = fileManager.containerURL(
            forSecurityApplicationGroupIdentifier: groupIdentifier
        ) {
            out.append(container.appendingPathComponent(statusFileName))
        }
        let home = homeDirectory ?? Self.currentHome(fileManager)
        out.append(
            home.appendingPathComponent(".dossier", isDirectory: true)
                .appendingPathComponent(statusFileName)
        )
        return out
    }

    /// `homeDirectoryForCurrentUser` is macOS-only. On iOS the equivalent is the
    /// app's own container, which is also the only place an iOS process could
    /// read from without the group — so the fallback stays meaningful on both
    /// platforms rather than being a Mac-shaped hole in the phone build.
    private static func currentHome(_ fileManager: FileManager) -> URL {
        #if os(macOS)
        return fileManager.homeDirectoryForCurrentUser
        #else
        return URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
        #endif
    }

    public static func statusFile(
        groupIdentifier: String = appGroupIdentifier,
        fileManager: FileManager = .default,
        homeDirectory: URL? = nil
    ) -> URL? {
        let all = candidates(
            groupIdentifier: groupIdentifier, fileManager: fileManager, homeDirectory: homeDirectory
        )
        return all.first { fileManager.fileExists(atPath: $0.path) } ?? all.first
    }
}

/// Reads the snapshot a widget renders from.
///
/// Every failure produces `WidgetSnapshot.never` rather than a throw, and the
/// reason why is a product decision rather than laziness: a widget extension
/// that throws shows the system's blank placeholder, which is precisely the
/// blank tile the mock forbids. A missing, unreadable or malformed file is a
/// state the design already draws — "Nothing running", the fleet count, and a
/// prompt to start something.
public struct WidgetSnapshotReader: Sendable {
    private let url: URL?

    public init(url: URL? = WidgetPaths.statusFile()) {
        self.url = url
    }

    public enum Outcome: Sendable, Equatable {
        case read
        /// No file. Nothing has ever been written, which is a first-run state.
        case absent
        /// A file that is there and is not a status document. Distinct from
        /// absent because it is a bug somewhere, and the two should not be
        /// reported as the same thing.
        case unreadable(String)
    }

    public func load() -> (snapshot: WidgetSnapshot, outcome: Outcome) {
        guard let url, let data = try? Data(contentsOf: url) else {
            return (.never, .absent)
        }
        do {
            return (try JSONDecoder().decode(WidgetSnapshot.self, from: data), .read)
        } catch {
            return (.never, .unreadable(String(describing: error)))
        }
    }
}
