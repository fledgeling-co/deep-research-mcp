import Foundation
import CryptoKit

/// Which CLI's config a skill is installed into.
public enum SkillTargetID: String, CaseIterable, Equatable, Sendable {
    case claude
    case codex
    case cursor

    /// The chip label in the mock's Settings row: `Claude ✓`, `Codex ✓`,
    /// `Cursor — out of date`.
    public var label: String {
        switch self {
        case .claude: return "Claude"
        case .codex: return "Codex"
        case .cursor: return "Cursor"
        }
    }

    /// Home-relative config root. Measured on disk rather than assumed: all three
    /// exist and all three hold one directory per skill.
    ///
    /// `~/.cursor/skills-cursor/` is Cursor's own bundled set and is deliberately
    /// **not** here — it is the vendor's directory, not the user's.
    public var skillsDirectory: String {
        switch self {
        case .claude: return ".claude/skills"
        case .codex: return ".codex/skills"
        case .cursor: return ".cursor/skills"
        }
    }
}

/// The skill being installed. The source path is configuration, not a constant:
/// it lives in a sibling repo and moving it should not need a rebuild.
public struct SkillSource: Equatable, Sendable {
    public let name: String
    public let root: URL

    public init(name: String = "dossier-report", root: URL) {
        self.name = name
        self.root = root
    }

    /// `~/Dev/fledgeling-plugins/plugins/dossier-report/skills/dossier-report/`,
    /// per APPS-00, which corrects an earlier assumption that it lived in
    /// `~/Dev/.claude/commands`.
    public static func `default`(
        home: URL = FileManager.default.homeDirectoryForCurrentUser
    ) -> SkillSource {
        SkillSource(root: home.appendingPathComponent(
            "Dev/fledgeling-plugins/plugins/dossier-report/skills/dossier-report",
            isDirectory: true
        ))
    }
}

/// What is at a target right now.
public enum SkillInstallState: Equatable, Sendable {
    /// Nothing there.
    case absent
    /// Byte-identical to the source.
    case current
    /// Installed by Dossier, and the source has moved on. The mock's
    /// `Cursor — out of date` chip.
    case outdated
    /// The target is a **symlink**. Found while measuring: entries under
    /// `~/.claude/skills/` are commonly symlinks into a shared `~/.agents/skills/`
    /// tree. Never followed, never overwritten — it is the user's arrangement.
    case linked(destination: URL)
    /// Files are there with no Dossier manifest. Someone installed it by hand, and
    /// the first-run screen promises nothing is changed without asking.
    case foreign
    /// The source itself could not be read, so no claim about the target is made.
    case sourceUnreadable(String)

    public var isInstalledAndCurrent: Bool {
        switch self {
        case .current, .linked: return true
        default: return false
        }
    }

    /// True when a plain `install` would write. `foreign` needs an explicit
    /// overwrite and is therefore not "needs install".
    public var needsInstall: Bool {
        switch self {
        case .absent, .outdated: return true
        default: return false
        }
    }

    public func chipTitle(for target: SkillTargetID) -> String {
        switch self {
        case .current: return "\(target.label) ✓"
        case .linked: return "\(target.label) — linked"
        case .outdated: return "\(target.label) — out of date"
        case .absent: return "\(target.label) — not installed"
        case .foreign: return "\(target.label) — installed by hand"
        case .sourceUnreadable: return "\(target.label) — source missing"
        }
    }
}

public struct SkillTargetStatus: Equatable, Sendable, Identifiable {
    public let id: SkillTargetID
    public let state: SkillInstallState
    public let directory: URL

    public init(id: SkillTargetID, state: SkillInstallState, directory: URL) {
        self.id = id
        self.state = state
        self.directory = directory
    }

    public var chipTitle: String { state.chipTitle(for: id) }
}

public enum SkillInstallError: Error, Equatable {
    case sourceUnreadable(String)
    /// A hand-installed copy is never clobbered silently.
    case refusedToOverwriteForeignInstall(SkillTargetID)
    /// A symlink is the user's arrangement, not ours to replace.
    case refusedToReplaceSymlink(SkillTargetID)
    case writeFailed(String)
}

/// Installs `/dossier-report` into each CLI's config so whichever runner is
/// chosen already has it.
///
/// Idempotent by digest rather than by timestamp: a timestamp says when a file was
/// touched, and a digest says whether the bytes differ, which is the actual
/// question behind the mock's "out of date" chip.
public struct SkillInstaller: Sendable {
    private let source: SkillSource
    private let home: URL

    public static let manifestName = ".dossier-install.json"

    /// Excluded from every digest. `.DS_Store` is the important one: Finder
    /// rewrites it whenever someone opens the folder, and including it would make
    /// a perfectly current install report itself out of date.
    private static let ignoredNames: Set<String> = [".DS_Store", manifestName]

    public init(
        source: SkillSource = .default(),
        home: URL = FileManager.default.homeDirectoryForCurrentUser
    ) {
        self.source = source
        self.home = home
    }

    /// Not stored: `FileManager` is not `Sendable`, and a `Sendable` struct holding
    /// one is an error in the Swift 6 language mode.
    private var fileManager: FileManager { .default }

    public func directory(for target: SkillTargetID) -> URL {
        home
            .appendingPathComponent(target.skillsDirectory, isDirectory: true)
            .appendingPathComponent(source.name, isDirectory: true)
    }

    // MARK: - Reading state

    public func statusOfAll() -> [SkillTargetStatus] {
        SkillTargetID.allCases.map { status(of: $0) }
    }

    public func status(of target: SkillTargetID) -> SkillTargetStatus {
        SkillTargetStatus(id: target, state: state(of: target), directory: directory(for: target))
    }

    public func state(of target: SkillTargetID) -> SkillInstallState {
        let destination = directory(for: target)

        // `attributesOfItem` does not follow symlinks, which is the whole reason it
        // is used here instead of `fileExists`.
        guard let attributes = try? fileManager.attributesOfItem(atPath: destination.path) else {
            return .absent
        }
        if attributes[.type] as? FileAttributeType == .typeSymbolicLink {
            let resolved = (try? fileManager.destinationOfSymbolicLink(atPath: destination.path))
                .map { URL(fileURLWithPath: $0, relativeTo: destination.deletingLastPathComponent()) }
            return .linked(destination: (resolved ?? destination).standardizedFileURL)
        }

        let manifest = destination.appendingPathComponent(Self.manifestName, isDirectory: false)
        if !fileManager.fileExists(atPath: manifest.path) {
            // An empty directory is not a hand-made install — it is a directory.
            // Refusing to write into one would be a puzzle with no way out.
            let contents = (try? files(under: destination)) ?? []
            return contents.isEmpty ? .absent : .foreign
        }

        let sourceDigest: String
        do {
            sourceDigest = try digest(of: source.root)
        } catch {
            return .sourceUnreadable("\(source.root.path) could not be read")
        }

        // The installed tree is re-digested rather than trusting the number the
        // manifest recorded, so an edit to the installed copy also reads as
        // out of date.
        guard let installedDigest = try? digest(of: destination) else { return .outdated }
        return installedDigest == sourceDigest ? .current : .outdated
    }

    // MARK: - Writing

    @discardableResult
    public func installAll(overwriteForeign: Bool = false) -> [SkillTargetID: Result<SkillInstallState, SkillInstallError>] {
        var results: [SkillTargetID: Result<SkillInstallState, SkillInstallError>] = [:]
        for target in SkillTargetID.allCases {
            do {
                results[target] = .success(try install(into: target, overwriteForeign: overwriteForeign))
            } catch let error as SkillInstallError {
                results[target] = .failure(error)
            } catch {
                results[target] = .failure(.writeFailed(error.localizedDescription))
            }
        }
        return results
    }

    /// Idempotent: `current` and `linked` write nothing at all.
    @discardableResult
    public func install(into target: SkillTargetID, overwriteForeign: Bool = false) throws -> SkillInstallState {
        let existing = state(of: target)
        switch existing {
        case .current:
            return .current
        case .linked:
            // A symlink resolving to a shared skills tree is the user's own
            // arrangement. Replacing it would silently detach every other tool
            // pointing at the same source.
            throw SkillInstallError.refusedToReplaceSymlink(target)
        case .foreign where !overwriteForeign:
            throw SkillInstallError.refusedToOverwriteForeignInstall(target)
        case let .sourceUnreadable(why):
            throw SkillInstallError.sourceUnreadable(why)
        case .absent, .outdated, .foreign:
            break
        }

        let files = try sourceFiles()
        guard !files.isEmpty else {
            throw SkillInstallError.sourceUnreadable("\(source.root.path) contains no files")
        }

        let destination = directory(for: target)
        let parent = destination.deletingLastPathComponent()
        do {
            try fileManager.createDirectory(at: parent, withIntermediateDirectories: true)
        } catch {
            throw SkillInstallError.writeFailed(error.localizedDescription)
        }

        // Staged in a SIBLING of the destination, so the swap is a rename within
        // one filesystem. An interrupted install then leaves a stray staging
        // directory rather than a half-written skill that reads as installed.
        let staging = parent.appendingPathComponent(
            ".\(source.name).staging-\(UUID().uuidString)", isDirectory: true
        )
        defer { try? fileManager.removeItem(at: staging) }

        do {
            try fileManager.createDirectory(at: staging, withIntermediateDirectories: true)
            for relative in files {
                let from = source.root.appendingPathComponent(relative)
                let to = staging.appendingPathComponent(relative)
                try fileManager.createDirectory(
                    at: to.deletingLastPathComponent(), withIntermediateDirectories: true
                )
                try fileManager.copyItem(at: from, to: to)
            }
            try writeManifest(into: staging, digest: try digest(of: source.root))

            if fileManager.fileExists(atPath: destination.path) {
                try fileManager.removeItem(at: destination)
            }
            try fileManager.moveItem(at: staging, to: destination)
        } catch {
            throw SkillInstallError.writeFailed(error.localizedDescription)
        }

        return .current
    }

    // MARK: - Digest

    /// SHA-256 over the sorted `(relative path, bytes)` set.
    ///
    /// Paths are hashed alongside contents so that a renamed file changes the
    /// digest — hashing contents alone would call a rename "current".
    public func digest(of root: URL) throws -> String {
        var hasher = SHA256()
        for relative in try files(under: root) {
            guard let pathBytes = relative.data(using: .utf8) else { continue }
            hasher.update(data: pathBytes)
            hasher.update(data: Data([0]))
            hasher.update(data: try Data(contentsOf: root.appendingPathComponent(relative)))
            hasher.update(data: Data([0]))
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    private func sourceFiles() throws -> [String] {
        try files(under: source.root)
    }

    /// Every regular file under `root`, as sorted relative paths.
    private func files(under root: URL) throws -> [String] {
        // Checked explicitly: `enumerator(at:)` hands back a working enumerator for
        // a directory that does not exist, and it then yields nothing. Without this
        // guard a deleted source hashes to the digest of an empty set, which reads
        // as "every install is out of date" rather than "the source is gone".
        var isDirectory: ObjCBool = false
        guard fileManager.fileExists(atPath: root.path, isDirectory: &isDirectory),
              isDirectory.boolValue
        else {
            throw SkillInstallError.sourceUnreadable("\(root.path) is not a directory")
        }

        guard let enumerator = fileManager.enumerator(
            at: root,
            includingPropertiesForKeys: [.isRegularFileKey],
            options: [.skipsHiddenFiles]
        ) else {
            throw SkillInstallError.sourceUnreadable("\(root.path) could not be enumerated")
        }

        let prefix = root.standardizedFileURL.path + "/"
        var found: [String] = []
        for case let url as URL in enumerator {
            guard (try? url.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true
            else { continue }
            let path = url.standardizedFileURL.path
            guard path.hasPrefix(prefix) else { continue }
            let relative = String(path.dropFirst(prefix.count))
            guard !Self.ignoredNames.contains(url.lastPathComponent) else { continue }
            found.append(relative)
        }
        return found.sorted()
    }

    private func writeManifest(into directory: URL, digest: String) throws {
        let manifest: [String: String] = [
            "version": "1",
            "skill": source.name,
            "digest": digest,
            "source": source.root.path,
            "installedAt": ISO8601DateFormatter().string(from: Date()),
        ]
        let data = try JSONSerialization.data(
            withJSONObject: manifest, options: [.sortedKeys, .prettyPrinted]
        )
        try data.write(
            to: directory.appendingPathComponent(Self.manifestName, isDirectory: false),
            options: .atomic
        )
    }
}
