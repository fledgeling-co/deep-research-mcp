import Foundation
import AppCore

/// Why a binary that exists cannot be used.
///
/// Three causes, not one, because they send a person to three different places: a
/// busy machine, a broken install, and a binary that is not what its name says.
public enum AmbiguityCause: Equatable, Sendable {
    /// The binary resolved but did not answer in time. Usually load, not damage.
    case versionProbeTimedOut(milliseconds: Int)
    /// The binary resolved and answered wrongly.
    case versionProbeFailed(String)
    /// The binary answered, and the answer identifies nothing.
    case versionDoesNotIdentify(reported: String)
}

/// What proved this binary is the vendor's.
public enum IdentificationRoute: String, Equatable, Sendable {
    /// `--version` named the product.
    case versionString
    /// `--version` named nothing, and the install location did.
    case installPath
}

/// The engine's four states, adopted unchanged.
///
/// `ambiguous` is the one that carries the brief's rule. A binary in this state is
/// never invoked: the alternative is handing a research job to a different
/// vendor's tool on a different bill.
public enum RunnerState: Equatable, Sendable {
    case absent
    case ambiguous(AmbiguityCause)
    /// Installed and identified, with no sign-in or key found.
    case presentUnauthed
    case ready
}

/// One runner, as the machine currently finds it.
public struct RunnerStatus: Equatable, Sendable, Identifiable {
    public let descriptor: RunnerDescriptor
    public let state: RunnerState
    public let resolvedPath: URL?
    public let version: String?
    public let identifiedBy: IdentificationRoute?

    public var id: RunnerID { descriptor.id }

    public init(
        descriptor: RunnerDescriptor,
        state: RunnerState,
        resolvedPath: URL? = nil,
        version: String? = nil,
        identifiedBy: IdentificationRoute? = nil
    ) {
        self.descriptor = descriptor
        self.state = state
        self.resolvedPath = resolvedPath
        self.version = version
        self.identifiedBy = identifiedBy
    }

    /// Only `ready` can run. In particular an ambiguous binary is never invoked,
    /// which is the acceptance criterion this whole type exists for.
    public var isSelectable: Bool { state == .ready }

    /// The chip in the mock's runner picker. Four states and two vocabularies: a
    /// CLI is *signed in*, an SDK is *keyed*, and the mock writes both.
    public var chipTitle: String {
        switch state {
        case .ready:
            return descriptor.kind == .hostedSDK ? "Key set" : "Signed in"
        case .presentUnauthed:
            return descriptor.kind == .hostedSDK ? "No key" : "Not signed in"
        case .absent:
            return "Not installed"
        case .ambiguous:
            return "Cannot be identified"
        }
    }

    /// Bridges to the shell's own design-rule type, whose `unavailable` case
    /// requires a reason — so there is no way to render a disabled runner silently.
    public var availability: RunnerAvailability {
        state == .ready ? .available : .unavailable(reason: detail)
    }

    /// The mono line under the row. "The reason is the actionable part."
    public var detail: String {
        switch state {
        case .ready:
            let route = identifiedBy == .installPath
                ? ", identified by install path rather than version string" : ""
            if descriptor.kind == .hostedSDK { return "your Vercel key is set" }
            return "installed (\(version ?? "unknown version")) and signed in\(route)"

        case .presentUnauthed:
            if descriptor.kind == .hostedSDK {
                return "add a Vercel key to use the AI SDK without a signed-in CLI"
            }
            guard let binary = descriptor.binary else { return "no sign-in found" }
            if binary.authPaths.isEmpty {
                return "installed (\(version ?? "unknown version")); this tool has no local sign-in to detect"
            }
            return "installed (\(version ?? "unknown version")) but no sign-in found: "
                + "run `\(binary.executableName)` once and sign in"

        case .absent:
            guard let binary = descriptor.binary else { return "not available" }
            return "`\(binary.executableName)` is not on PATH"

        case let .ambiguous(cause):
            return Self.describe(cause, descriptor: descriptor, path: resolvedPath)
        }
    }

    private static func describe(
        _ cause: AmbiguityCause,
        descriptor: RunnerDescriptor,
        path: URL?
    ) -> String {
        let name = descriptor.binary?.executableName ?? descriptor.label
        switch cause {
        case let .versionProbeTimedOut(milliseconds):
            return "the binary resolved but did not answer within \(milliseconds)ms, so its "
                + "identity is unconfirmed. This is usually a busy machine rather than a broken "
                + "install — check again when the load drops"
        case let .versionProbeFailed(message):
            return "the binary resolved but its version check failed, so its identity is "
                + "unconfirmed: \(message.prefix(160))"
        case let .versionDoesNotIdentify(reported):
            let where_ = path.map { " resolves to \($0.path) and" } ?? ""
            return "`\(name)`\(where_) reports \"\(reported)\", which does not identify it as "
                + "\(descriptor.label). Several vendors ship binaries with these names, so this "
                + "one is not used."
        }
    }
}

/// Detection. Local, offline, free, and it never reads a credential.
///
/// The whole of the identity rule is `identify(...)` below, and it is the engine's
/// rule rather than a second version of it.
public struct RunnerProbe: Sendable {
    private let locator: BinaryLocating
    private let versionProbe: VersionProbing
    private let existence: PathExistenceChecking
    private let home: URL
    private let vercelKey: VercelKeyChecking

    public init(
        locator: BinaryLocating = SystemBinaryLocator(),
        versionProbe: VersionProbing = SystemVersionProbe(),
        existence: PathExistenceChecking = SystemPathExistence(),
        home: URL = FileManager.default.homeDirectoryForCurrentUser,
        vercelKey: VercelKeyChecking = NoVercelKey()
    ) {
        self.locator = locator
        self.versionProbe = versionProbe
        self.existence = existence
        self.home = home
        self.vercelKey = vercelKey
    }

    /// Every runner, with each distinct binary probed exactly once.
    ///
    /// The two Claude rows share an install, so probing per row would run the same
    /// `--version` twice and — worse — could report one row signed in and the other
    /// not if the two probes straddled a sign-out.
    public func probeAll() -> [RunnerStatus] {
        var byExecutable: [String: RunnerStatus] = [:]
        return RunnerCatalogue.all.map { descriptor in
            guard let name = descriptor.binary?.executableName else { return probe(descriptor) }
            if let already = byExecutable[name] {
                return RunnerStatus(
                    descriptor: descriptor,
                    state: already.state,
                    resolvedPath: already.resolvedPath,
                    version: already.version,
                    identifiedBy: already.identifiedBy
                )
            }
            let fresh = probe(descriptor)
            byExecutable[name] = fresh
            return fresh
        }
    }

    public func probe(_ descriptor: RunnerDescriptor) -> RunnerStatus {
        guard let binary = descriptor.binary else { return probeHostedSDK(descriptor) }

        guard let resolved = locator.locate(binary.executableName) else {
            return RunnerStatus(descriptor: descriptor, state: .absent)
        }

        let version: String
        switch versionProbe.probeVersion(executable: resolved, arguments: binary.versionArguments) {
        case let .success(reported):
            version = reported
        case let .failure(failure):
            let cause: AmbiguityCause
            switch failure {
            case let .timedOut(milliseconds): cause = .versionProbeTimedOut(milliseconds: milliseconds)
            case let .failed(message): cause = .versionProbeFailed(message)
            }
            return RunnerStatus(descriptor: descriptor, state: .ambiguous(cause), resolvedPath: resolved)
        }

        guard let route = identify(binary, version: version, resolvedPath: resolved) else {
            return RunnerStatus(
                descriptor: descriptor,
                state: .ambiguous(.versionDoesNotIdentify(reported: version)),
                resolvedPath: resolved,
                version: version
            )
        }

        // A tool with no auth path to look for cannot be proven signed in, so it
        // reports the weaker state rather than the flattering one.
        let signedIn = !binary.authPaths.isEmpty && binary.authPaths.contains {
            existence.exists(home.appendingPathComponent($0))
        }
        return RunnerStatus(
            descriptor: descriptor,
            state: signedIn ? .ready : .presentUnauthed,
            resolvedPath: resolved,
            version: version,
            identifiedBy: route
        )
    }

    /// The identity rule, whole.
    ///
    /// Nil means ambiguous. Note what the path check is applied to: the **parent
    /// directory** of the resolved binary, never the whole path. Matching the whole
    /// path would let a hint of `/claude/` be satisfied by the binary being *named*
    /// `claude`, which is the one thing already known and proves nothing.
    private func identify(
        _ binary: BinarySignature,
        version: String,
        resolvedPath: URL
    ) -> IdentificationRoute? {
        let reported = version.lowercased()
        if binary.identityTokens.contains(where: { reported.contains($0.lowercased()) }) {
            return .versionString
        }
        let directory = resolvedPath.deletingLastPathComponent().path
        if binary.pathHints.contains(where: { directory.contains($0) }) {
            return .installPath
        }
        return nil
    }

    /// No binary, so nothing to find, time out or misidentify. One question only.
    private func probeHostedSDK(_ descriptor: RunnerDescriptor) -> RunnerStatus {
        RunnerStatus(
            descriptor: descriptor,
            state: vercelKey.hasVercelKey ? .ready : .presentUnauthed
        )
    }
}
