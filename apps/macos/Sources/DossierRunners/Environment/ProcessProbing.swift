import Foundation

// Everything that touches the machine, behind three protocols. The probe logic
// depends on these and never on `Process`, `PATH` or the home directory directly,
// so `DossierRunnersTests` asserts the identity rules without spawning a binary or
// reading a real config file.

/// Finds an executable on `PATH` and resolves symlinks.
///
/// Resolving is not incidental: the engine's installers symlink through the
/// vendor's own directory (`~/.grok/bin` into `~/.grok/downloads/`), and the
/// resolved location is where install provenance actually lives.
public protocol BinaryLocating: Sendable {
    func locate(_ executableName: String) -> URL?
}

/// Why a version probe produced no usable answer.
///
/// The two cases are kept apart because they send a user to different places, and
/// the engine records the cost of conflating them: under load a `--version` probe
/// can exceed its timeout on a perfectly healthy CLI, and reporting that as
/// "identity unconfirmed" sends someone to reinstall something that was never
/// broken.
public enum VersionProbeFailure: Error, Equatable, Sendable {
    case timedOut(milliseconds: Int)
    case failed(String)
}

/// Runs a binary's version arguments and returns its first line of output.
public protocol VersionProbing: Sendable {
    func probeVersion(
        executable: URL,
        arguments: [String]
    ) -> Result<String, VersionProbeFailure>
}

/// Whether a path exists. Used only to infer sign-in from the **presence** of a
/// config path — nothing here opens one, because opening a credential file to
/// check whether a credential exists is itself the thing to avoid.
public protocol PathExistenceChecking: Sendable {
    func exists(_ url: URL) -> Bool
}

// MARK: - The real implementations

public struct SystemBinaryLocator: BinaryLocating {
    private let pathVariable: String

    public init(pathVariable: String = ProcessInfo.processInfo.environment["PATH"] ?? "") {
        self.pathVariable = pathVariable
    }

    public func locate(_ executableName: String) -> URL? {
        for directory in pathVariable.split(separator: ":", omittingEmptySubsequences: true) {
            let candidate = URL(fileURLWithPath: String(directory))
                .appendingPathComponent(executableName, isDirectory: false)
            guard FileManager.default.isExecutableFile(atPath: candidate.path) else { continue }
            return candidate.resolvingSymlinksInPath()
        }
        return nil
    }
}

public struct SystemVersionProbe: VersionProbing {
    private let timeoutMilliseconds: Int

    /// Four seconds, matching the engine's own probe budget.
    public init(timeoutMilliseconds: Int = 4_000) {
        self.timeoutMilliseconds = timeoutMilliseconds
    }

    public func probeVersion(
        executable: URL,
        arguments: [String]
    ) -> Result<String, VersionProbeFailure> {
        let process = Process()
        // CP §4: an argument array and a resolved executable, never a shell string.
        // There is no code path here that interpolates anything into a command.
        process.executableURL = executable
        process.arguments = arguments

        let output = Pipe()
        let errors = Pipe()
        process.standardOutput = output
        process.standardError = errors
        // stdin closed. The engine's bug worth not repeating: a CLI handed
        // everything it needs in argv may still decide it wants stdin, and an open
        // pipe leaves it waiting on input nobody will ever write.
        process.standardInput = FileHandle.nullDevice

        do {
            try process.run()
        } catch {
            return .failure(.failed(error.localizedDescription))
        }

        // Read before waiting: a binary that fills the 64K pipe buffer while we
        // wait on exit deadlocks against a `waitUntilExit` that never returns.
        let stdout = output.fileHandleForReading.readDataToEndOfFile()
        let stderr = errors.fileHandleForReading.readDataToEndOfFile()

        let deadline = DispatchTime.now() + .milliseconds(timeoutMilliseconds)
        let finished = DispatchQueue.global()
        let semaphore = DispatchSemaphore(value: 0)
        finished.async {
            process.waitUntilExit()
            semaphore.signal()
        }
        if semaphore.wait(timeout: deadline) == .timedOut {
            process.terminate()
            return .failure(.timedOut(milliseconds: timeoutMilliseconds))
        }

        let combined = [stdout, stderr]
            .compactMap { String(data: $0, encoding: .utf8) }
            .joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard process.terminationStatus == 0 else {
            let last = combined.split(separator: "\n").last.map(String.init) ?? ""
            return .failure(.failed(
                "exited \(process.terminationStatus)\(last.isEmpty ? "" : ": \(last.prefix(200))")"
            ))
        }

        let firstLine = combined
            .split(separator: "\n", maxSplits: 1)
            .first
            .map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        return .success(firstLine)
    }
}

// `FileManager` is not `Sendable`, so a `Sendable` struct cannot store one — a
// warning under tools 5.9 and an error in the Swift 6 language mode this repo's
// other Swift package already uses. `FileManager.default` is documented as safe to
// use from multiple threads for these operations, and the injection point that
// mattered for testing is the protocol, not the file manager.
public struct SystemPathExistence: PathExistenceChecking {
    public init() {}

    public func exists(_ url: URL) -> Bool {
        FileManager.default.fileExists(atPath: url.path)
    }
}
