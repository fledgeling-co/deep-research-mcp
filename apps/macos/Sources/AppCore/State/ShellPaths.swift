import Foundation

/// Where the shell's file contract lives on disk.
///
/// One place, computed once, so no caller can point a reader or a writer somewhere
/// else. `RunStoreBoundary` depends on that.
public struct ShellPaths: Sendable, Equatable {
    public let root: URL

    /// `~/.dossier`.
    public init(root: URL) { self.root = root }

    public static func `default`(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> ShellPaths {
        ShellPaths(root: home.appendingPathComponent(".dossier", isDirectory: true))
    }

    /// Written by the working part of the system, read by the shell. Never written here.
    public var statusFile: URL { root.appendingPathComponent("status.json", isDirectory: false) }

    /// Written by the shell, consumed by the working part of the system.
    public var intentsDirectory: URL { root.appendingPathComponent("intents", isDirectory: true) }

    /// The run store proper: journals, ledgers, in-flight state. Named here **only**
    /// so `RunStoreBoundary` can assert nothing in the shell ever resolves into it.
    public var runStoreDirectory: URL { root.appendingPathComponent("runs", isDirectory: true) }

    /// The per-provider spending ceilings this Mac holds.
    ///
    /// A **sibling** of the status file, written by the host and read by the
    /// host. Not `UserDefaults`: the process that owns a ceiling is the one that
    /// refuses against it, and `RunHost` is explicitly written so that moving it
    /// into a launchd agent changes nothing — a file survives that move and a
    /// preference domain does not.
    ///
    /// The shell never writes here and needs no new guard to be stopped from
    /// doing so: `IntentWriter` computes its own destination and `RunStoreBoundary`
    /// refuses anything outside `intents/`.
    public var budgetsFile: URL { root.appendingPathComponent("budgets.json", isDirectory: false) }

    /// Reports already on this device: one `dossier-<slug>/` bundle per report,
    /// exactly as `ReportExport.write` produces it, plus a metadata sidecar
    /// beside each.
    ///
    /// A **sibling** of the run store, never inside it. The shell reads this
    /// directory and `ReportLibrary` has no write API at all, so the arrangement
    /// is the same one `statusFile` has: the working part publishes, the shell
    /// reads, and a wedged UI can do nothing to either.
    public var reportsDirectory: URL { root.appendingPathComponent("reports", isDirectory: true) }
}

/// The invariant the whole feature turns on.
///
/// The brief: *"The UI cannot corrupt an in-flight run (lifeline file-contract
/// pattern)."* That is enforced structurally rather than by review — the shell has
/// exactly one writer (`IntentWriter`), it computes its own destination, and this
/// type is what proves the destination is inside the intents directory and nowhere
/// near the run store.
public enum RunStoreBoundary {
    /// True only when `url` resolves inside the intents directory. Path traversal
    /// (`../../runs/x.json`) resolves out and returns false.
    public static func isWithinIntents(_ url: URL, paths: ShellPaths) -> Bool {
        let target = url.standardizedFileURL.resolvingSymlinksInPath().path
        let intents = paths.intentsDirectory.standardizedFileURL.resolvingSymlinksInPath().path
        let prefix = intents.hasSuffix("/") ? intents : intents + "/"
        return target.hasPrefix(prefix)
    }

    /// True when `url` resolves anywhere inside the run store. Nothing the shell
    /// writes may ever satisfy this.
    public static func touchesRunStore(_ url: URL, paths: ShellPaths) -> Bool {
        let target = url.standardizedFileURL.resolvingSymlinksInPath().path
        let store = paths.runStoreDirectory.standardizedFileURL.resolvingSymlinksInPath().path
        return target == store || target.hasPrefix(store.hasSuffix("/") ? store : store + "/")
    }

    /// The status file is read-only to the shell. Asserted rather than assumed
    /// because "the UI writes a status update" is the most natural wrong thing to
    /// build next, and it is exactly what corrupts a live run.
    public static func isReadOnlyToShell(_ url: URL, paths: ShellPaths) -> Bool {
        url.standardizedFileURL.path == paths.statusFile.standardizedFileURL.path
    }
}
