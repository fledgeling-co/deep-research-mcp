import Foundation

/// Why a status read produced what it produced.
///
/// Every failure degrades to `StatusSnapshot.empty` — an absent, unreadable,
/// malformed or future-versioned file must never throw into the UI, because the
/// common case on a fresh install is "no file yet" and a shell that crashes on it
/// is unusable. The outcome is carried alongside so the popover can say *which*
/// nothing it is showing.
public enum StatusLoadOutcome: Equatable, Sendable {
    case loaded
    /// No file. The normal first-run state.
    case absent
    /// Present but could not be read (permissions, a partial write mid-rename).
    case unreadable(String)
    /// Present and readable but not the shape we expect.
    case malformed(String)
    /// Written by a newer sibling than this shell understands.
    case unsupportedVersion(Int)

    public var isFailure: Bool {
        if case .loaded = self { return false }
        if case .absent = self { return false }
        return true
    }
}

public struct StatusLoad: Equatable, Sendable {
    public let snapshot: StatusSnapshot
    public let outcome: StatusLoadOutcome

    public init(snapshot: StatusSnapshot, outcome: StatusLoadOutcome) {
        self.snapshot = snapshot
        self.outcome = outcome
    }
}

/// Reads the status file. **Has no write API of any kind**, and that absence is
/// the point — see `RunStoreBoundary`.
public struct StatusReader: Sendable {
    private let paths: ShellPaths
    private let readData: @Sendable (URL) throws -> Data
    private let fileExists: @Sendable (URL) -> Bool

    public init(
        paths: ShellPaths = .default(),
        readData: @escaping @Sendable (URL) throws -> Data = { try Data(contentsOf: $0) },
        fileExists: @escaping @Sendable (URL) -> Bool = { FileManager.default.fileExists(atPath: $0.path) }
    ) {
        self.paths = paths
        self.readData = readData
        self.fileExists = fileExists
    }

    public func load() -> StatusLoad {
        guard fileExists(paths.statusFile) else {
            return StatusLoad(snapshot: .empty, outcome: .absent)
        }
        let data: Data
        do {
            data = try readData(paths.statusFile)
        } catch {
            return StatusLoad(snapshot: .empty, outcome: .unreadable(error.localizedDescription))
        }
        return Self.decode(data)
    }

    /// Split out so the decode path is testable without a filesystem.
    public static func decode(_ data: Data) -> StatusLoad {
        // Read the version before the body: a newer sibling's file is a known state,
        // not a parse failure, and conflating the two loses the actionable message.
        struct VersionProbe: Decodable { let version: Int? }
        let decoder = JSONDecoder()
        if let probe = try? decoder.decode(VersionProbe.self, from: data),
           let version = probe.version,
           version > StatusSnapshot.currentVersion {
            return StatusLoad(snapshot: .empty, outcome: .unsupportedVersion(version))
        }
        do {
            let snapshot = try decoder.decode(StatusSnapshot.self, from: data)
            return StatusLoad(snapshot: snapshot, outcome: .loaded)
        } catch {
            return StatusLoad(snapshot: .empty, outcome: .malformed(String(describing: error)))
        }
    }
}
