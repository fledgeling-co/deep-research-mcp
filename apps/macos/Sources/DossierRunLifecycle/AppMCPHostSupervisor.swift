import Foundation
import AppCore
import DossierRunners

/// The Mac app's supervision of `dossier-app-mcp`.
///
/// `AppMCPHostPlan` decides *what* to run and holds every rule worth asserting;
/// this starts it, watches for the one line that proves it is listening, keeps a
/// bounded tail of its diagnostics, and stops it. Nothing here forms an opinion
/// about the command line or the environment — a second opinion about what to
/// run is how the credential ends up somewhere the plan says it never goes.
///
/// It spawns through `ProcessSpawning`, the seam `DOS-cli-spawn` built, so every
/// test below runs with no subprocess.
///
/// ### Why the "listening" line is the readiness signal
///
/// A pid is not readiness: a Node process exists for the whole of module loading
/// and would still be there if the port were already taken. The server prints
/// `Listening on http://127.0.0.1:<port>/mcp` after `server.start` resolves, so
/// that line is the first moment an agent's connection would succeed. Waiting
/// for it rather than for a timer is the difference between telling a user the
/// endpoint is ready and hoping.
public final class AppMCPHostSupervisor: @unchecked Sendable {
    /// What the Settings row shows.
    public enum State: Equatable, Sendable {
        case stopped
        /// Spawned, not yet listening.
        case starting
        /// Ready. The endpoint an agent connects to.
        case listening(endpoint: String)
        /// It stopped, and this is why. Never a bare code.
        case failed(reason: String)

        public var isRunning: Bool {
            switch self {
            case .starting, .listening: return true
            case .stopped, .failed: return false
            }
        }
    }

    /// How many diagnostic lines are kept.
    ///
    /// Enough to carry a Node stack trace and a refusal message, and bounded
    /// because a server that fails in a loop would otherwise grow this without
    /// limit for the lifetime of the app.
    public static let transcriptLimit = 60

    /// The prefix `packages/app-mcp` prints once the transport is up.
    static let listeningMarker = "Listening on "

    private let spawner: ProcessSpawning
    private let lock = NSLock()
    private var child: SpawnedChild?
    private var stateStorage: State = .stopped
    private var transcript: [String] = []
    private var onStateChange: (@Sendable (State) -> Void)?

    public init(spawner: ProcessSpawning) {
        self.spawner = spawner
    }

    public var state: State {
        lock.lock(); defer { lock.unlock() }
        return stateStorage
    }

    /// The last lines the server printed, newest last.
    ///
    /// Diagnostics only. The server writes nothing but the MCP protocol to
    /// stdout and every message to stderr, and it prints no credential on either
    /// — so this is safe to show in Settings, which is the only reason it exists.
    public var recentOutput: [String] {
        lock.lock(); defer { lock.unlock() }
        return transcript
    }

    public func observeState(_ observer: @escaping @Sendable (State) -> Void) {
        lock.lock(); onStateChange = observer; lock.unlock()
    }

    /// Start the planned server. Idempotent: starting a running host is a no-op
    /// rather than a second process fighting for the same port.
    @discardableResult
    public func start(_ plan: AppMCPHostPlan) -> Result<Void, SpawnError> {
        lock.lock()
        if child != nil {
            lock.unlock()
            return .success(())
        }
        transcript.removeAll()
        lock.unlock()

        transition(to: .starting)

        do {
            let started = try spawner.spawn(
                plan.invocation,
                onLine: { [weak self] channel, line in
                    self?.received(line, channel: channel, endpoint: plan.endpoint)
                },
                onExit: { [weak self] exit in
                    self?.ended(exit)
                }
            )
            lock.lock(); child = started; lock.unlock()
            return .success(())
        } catch let error as SpawnError {
            transition(to: .failed(reason: reasonFor(error)))
            return .failure(error)
        } catch {
            transition(to: .failed(reason: error.localizedDescription))
            return .failure(.couldNotSpawn(error.localizedDescription))
        }
    }

    /// Stop it, and stop its children with it.
    ///
    /// `terminateGroup` rather than a signal to the parent: `npx` execs a Node
    /// process of its own, and killing only the launcher leaves the server
    /// holding the port — which the next start would then fail on, for a reason
    /// that looks nothing like the cause.
    public func stop(graceSeconds: TimeInterval = 3) {
        lock.lock()
        let running = child
        child = nil
        lock.unlock()

        running?.terminateGroup(graceSeconds: graceSeconds)
        transition(to: .stopped)
    }

    // MARK: - Internals

    private func received(_ line: String, channel: OutputChannel, endpoint: String) {
        lock.lock()
        transcript.append(line)
        if transcript.count > Self.transcriptLimit {
            transcript.removeFirst(transcript.count - Self.transcriptLimit)
        }
        let wasStarting = stateStorage == .starting
        lock.unlock()

        if wasStarting, line.contains(Self.listeningMarker) {
            transition(to: .listening(endpoint: endpoint))
        }
    }

    private func ended(_ exit: ProcessExit) {
        lock.lock()
        child = nil
        let tail = transcript.last
        lock.unlock()

        if exit.succeeded {
            transition(to: .stopped)
            return
        }
        transition(to: .failed(reason: Self.reason(for: exit, lastLine: tail)))
    }

    private func transition(to next: State) {
        lock.lock()
        stateStorage = next
        let observer = onStateChange
        lock.unlock()
        observer?(next)
    }

    private func reasonFor(_ error: SpawnError) -> String {
        switch error {
        case .couldNotSpawn(let detail): return "Could not start the server: \(detail)"
        case .pipeFailed(let detail): return "Could not read the server's output: \(detail)"
        }
    }

    /// A sentence, not a code.
    ///
    /// `EX_CONFIG` gets its own, because it is the one exit a user can act on
    /// without reading anything else: the server refused to start over a
    /// configuration variable and printed which one.
    static func reason(for exit: ProcessExit, lastLine: String?) -> String {
        let tail = (lastLine?.isEmpty == false) ? " \(lastLine ?? "")" : ""
        if let signal = exit.signalName {
            return "The server was stopped by \(signal).\(tail)"
        }
        if exit.code == 78 {
            return "The server refused to start over its configuration.\(tail)"
        }
        return "The server exited with code \(exit.code.map(String.init) ?? "unknown").\(tail)"
    }
}
