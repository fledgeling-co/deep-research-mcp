import Foundation
import DossierRunners

/// Which stream a line came from.
///
/// Kept apart rather than merged because they are used differently: stdout is a
/// CLI's work, and stderr is where the sentence that explains a failure lives.
/// `FailureClassifier` reads patterns out of stderr, so merging the two would
/// hand it a transcript to match against instead of a diagnostic.
public enum OutputChannel: String, Equatable, Sendable {
    case standardOutput
    case standardError
}

/// How a child ended.
///
/// Shaped to become a `FailureEvidence` without a translation table: the two
/// fields it carries are the two fields that type asks for about a process. This
/// feature forms no opinion about what an exit code *means* — `FailureClassifier`
/// already owns that, and a second opinion about whether a dead runner is worth
/// retrying is a way to buy a second report or abandon a paid one.
public struct ProcessExit: Equatable, Sendable {
    /// Present when the child exited normally.
    public let code: Int32?
    /// Present when the child was killed — `SIGKILL`, `SIGTERM`, `SIGSEGV`.
    public let signalName: String?

    public init(code: Int32?, signalName: String? = nil) {
        self.code = code
        self.signalName = signalName
    }

    public var wasSignalled: Bool { signalName != nil }
    public var succeeded: Bool { code == 0 && signalName == nil }

    /// The signal names a spawned CLI actually dies of. Anything else is reported
    /// by number rather than guessed at a name.
    public static func nameOfSignal(_ signal: Int32) -> String {
        switch signal {
        case SIGHUP: return "SIGHUP"
        case SIGINT: return "SIGINT"
        case SIGQUIT: return "SIGQUIT"
        case SIGILL: return "SIGILL"
        case SIGABRT: return "SIGABRT"
        case SIGFPE: return "SIGFPE"
        case SIGKILL: return "SIGKILL"
        case SIGBUS: return "SIGBUS"
        case SIGSEGV: return "SIGSEGV"
        case SIGPIPE: return "SIGPIPE"
        case SIGTERM: return "SIGTERM"
        case SIGXCPU: return "SIGXCPU"
        case SIGXFSZ: return "SIGXFSZ"
        default: return "signal \(signal)"
        }
    }
}

/// A running child, and the two questions worth asking about one.
///
/// `terminateGroup` rather than `terminate`: a CLI runner is a Node program that
/// spawns its own children, and killing only the parent leaves those children
/// running against a provider — spending quota for a run the person stopped. The
/// method is named for the guarantee so a caller cannot reach for the weaker one.
public protocol SpawnedChild: AnyObject, Sendable {
    var pid: Int32 { get }
    /// False once the child has been reaped. Used to decide whether signalling is
    /// still safe: a reaped pid can be recycled, and signalling a recycled one
    /// kills something else entirely.
    var isRunning: Bool { get }

    /// `SIGTERM` to the whole group, then `SIGKILL` after the grace period.
    ///
    /// Two signals rather than one so a CLI gets the chance to close a provider
    /// connection cleanly, and one deadline so a CLI that ignores `SIGTERM` still
    /// stops.
    func terminateGroup(graceSeconds: TimeInterval)
}

public enum SpawnError: Error, Equatable {
    case couldNotSpawn(String)
    case pipeFailed(String)
}

/// The seam this whole feature exists to fill.
///
/// Everything above it — the engine, the guard, the catalogue — deals in values.
/// This is the one protocol that touches the machine, and it is injected so every
/// recovery test in `RunStoreTests` still runs with no subprocess at all.
///
/// The invocation is a `RunnerInvocation` and nothing else: a resolved executable,
/// an argument array, and an environment composed by allowlist. There is no
/// overload taking a command string, so the injection shape cannot be expressed
/// here any more than it can in `DossierRunners` (CP §4 A03).
public protocol ProcessSpawning: Sendable {
    /// Starts the child and returns immediately.
    ///
    /// `onLine` is called for each complete line, on an unspecified queue.
    /// `onExit` is called exactly once, after both streams have drained, so the
    /// last line a failing CLI printed is delivered before the failure it
    /// explains.
    func spawn(
        _ invocation: RunnerInvocation,
        onLine: @escaping @Sendable (OutputChannel, String) -> Void,
        onExit: @escaping @Sendable (ProcessExit) -> Void
    ) throws -> SpawnedChild
}
