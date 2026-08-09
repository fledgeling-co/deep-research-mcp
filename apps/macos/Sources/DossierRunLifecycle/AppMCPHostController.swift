import Foundation
import AppCore
import DossierRunners

/// The caller `AppMCPHostSupervisor` did not have.
///
/// `DOS-app-mcp-publish` shipped `AppMCPHostPlan` and `AppMCPHostSupervisor`
/// complete and tested, and deferred DC-4 — *"wiring the macOS supervisor to a
/// Settings toggle and app lifecycle"* — because the Settings surface was held
/// by a live sibling. A supervisor with no caller is a process that never starts
/// and, more quietly, one that could never be stopped either.
///
/// ### Why this exists rather than the toggle calling `start`
///
/// The same reason `HostTicker` exists rather than `ShellStore` owning a timer,
/// and it is the shell's founding rule: controls record what somebody wants and
/// something else does it. A `Toggle` whose `onChange` spawned `npx` would block
/// the main thread on a package fetch the first time it ran, and would be a
/// piece of UI that can hang on somebody else's binary.
///
/// So the toggle writes `ShellSettings.agentModeEnabled` and reads
/// `state`; this reconciles the two. `apply()` is idempotent — it compares the
/// preference against what is running and does only the difference — so calling
/// it on a tick, on a change, or twice by accident all land in the same place.
public final class AppMCPHostController: @unchecked Sendable {

    /// What the Settings row shows.
    ///
    /// A superset of the supervisor's own states, because a plan can be refused
    /// before any process exists — no Node on the PATH, no device credential —
    /// and "off" and "could not start" are different things to tell somebody.
    public enum Presentation: Equatable, Sendable {
        case off
        case starting
        case listening(endpoint: String)
        /// The supervisor's stated reason, or a refusal from the planner. Never
        /// a bare code: `AppMCPHostRefusal.message` already wrote every sentence.
        case unavailable(reason: String)

        public var isRunning: Bool {
            switch self {
            case .starting, .listening: true
            case .off, .unavailable: false
            }
        }
    }

    private let supervisor: AppMCPHostSupervisor
    private let settings: ShellSettings
    private let makeSettings: @Sendable () -> Result<AppMCPHostSettings, AppMCPHostRefusal>
    private let locator: BinaryLocating
    private let existence: PathExistenceChecking
    private let lock = NSLock()
    private var presentation: Presentation = .off
    private var running = false
    private var observer: (@Sendable (Presentation) -> Void)?

    /// The last thing the server printed, for the row's diagnostic line.
    ///
    /// Diagnostics from a server that is listening — **not** the output of a run
    /// that is executing — so the row renders it as mono faint text and never as
    /// the dark terminal block. DESIGN.md reserves that block for a live run, and
    /// this is the place that rule is easiest to break, because the content
    /// genuinely is console output.
    public var lastOutputLine: String? { supervisor.recentOutput.last }

    public init(
        supervisor: AppMCPHostSupervisor,
        settings: ShellSettings,
        // A closure rather than a value: the credential and the endpoint can
        // change while the app is running, and re-reading at start time means a
        // Mac paired after launch does not have to be relaunched.
        //
        // It answers with a REFUSAL rather than nil, because "this Mac has never
        // paired" and "the fleet turned this Mac down" are different sentences
        // and only one of them is fixed by pairing.
        hostSettings: @escaping @Sendable () -> Result<AppMCPHostSettings, AppMCPHostRefusal>,
        locator: BinaryLocating = SystemBinaryLocator(),
        existence: PathExistenceChecking = SystemPathExistence()
    ) {
        self.supervisor = supervisor
        self.settings = settings
        self.makeSettings = hostSettings
        self.locator = locator
        self.existence = existence

        supervisor.observeState { [weak self] state in
            self?.adopt(state)
        }
    }

    public var state: Presentation {
        lock.lock(); defer { lock.unlock() }
        return presentation
    }

    public func observe(_ observer: @escaping @Sendable (Presentation) -> Void) {
        lock.lock(); self.observer = observer; lock.unlock()
    }

    /// Reconcile what is running with what the person asked for.
    ///
    /// Idempotent in both directions. Safe to call on every tick.
    public func apply() {
        let wanted = settings.agentModeEnabled
        lock.lock()
        let isRunning = running
        lock.unlock()

        switch (wanted, isRunning) {
        case (true, false): startHost()
        case (false, true): stop()
        case (true, true), (false, false): break
        }
    }

    /// Stop the server and its children.
    ///
    /// Wired to `ShellStore.stop()` and to app termination. Without the second,
    /// quitting the app leaves a Node process holding port 8788 — and the next
    /// launch fails to bind, for a reason that looks nothing like the cause.
    public func stop() {
        lock.lock()
        running = false
        lock.unlock()
        supervisor.stop()
        publish(.off)
    }

    /// What the local server needs, or why it cannot have it.
    ///
    /// Here rather than in `ShellStore` because `AppMain` is outside SPM and
    /// `swift test` cannot reach it — the same reason every other state decision
    /// in this app lives in a library target. `ShellStore` supplies the endpoint
    /// and keeps the pasteboard.
    ///
    /// The access token is minted on first use and stored beside the credential
    /// (`DeviceCredential.accessToken`). It is generated locally because nothing
    /// outside this Mac issues or verifies one: it is the bearer an agent on this
    /// machine presents to a loopback server. `AppMCPHostPlan` refuses on the
    /// credential first, which is why `DOS-macos-settings-wires` §8 sequenced the
    /// token to land with the credential rather than before it.
    public static func hostSettings(
        credential: DeviceCredential,
        endpoint: @Sendable () -> String
    ) -> Result<AppMCPHostSettings, AppMCPHostRefusal> {
        switch credential.state {
        case .absent:
            return .failure(.credentialMissing)
        case .rejected:
            return .failure(.credentialRejected)
        case let .present(bearer):
            return .success(
                AppMCPHostSettings(
                    cloudURL: endpoint(),
                    deviceCredential: bearer,
                    accessToken: credential.accessToken()
                )
            )
        }
    }

    // MARK: - Internals

    private func startHost() {
        let hostSettings: AppMCPHostSettings
        switch makeSettings() {
        case let .failure(refusal):
            // The planner's own sentences, so the row says one thing about a
            // credential rather than two.
            publish(.unavailable(reason: refusal.message))
            return
        case let .success(resolved):
            hostSettings = resolved
        }

        switch AppMCPHostPlan.plan(settings: hostSettings, locator: locator, exists: existence) {
        case let .failure(refusal):
            publish(.unavailable(reason: refusal.message))

        case let .success(plan):
            lock.lock(); running = true; lock.unlock()
            publish(.starting)
            if case let .failure(error) = supervisor.start(plan) {
                lock.lock(); running = false; lock.unlock()
                publish(.unavailable(reason: reason(for: error)))
            }
        }
    }

    /// The supervisor's state, translated. Its `.failed` is this type's
    /// `.unavailable`, and a clean `.stopped` while the preference is still on
    /// means the server exited by itself — which is `off` only if nobody asked
    /// for it.
    private func adopt(_ state: AppMCPHostSupervisor.State) {
        switch state {
        case .stopped:
            lock.lock(); running = false; lock.unlock()
            publish(.off)
        case .starting:
            publish(.starting)
        case let .listening(endpoint):
            publish(.listening(endpoint: endpoint))
        case let .failed(reason):
            lock.lock(); running = false; lock.unlock()
            publish(.unavailable(reason: reason))
        }
    }

    /// Publishes a change, and only a change.
    ///
    /// Both this type and the supervisor announce a transition — this one when
    /// it decides to start, the supervisor when the process actually gets there
    /// — so `.starting` and `.off` each arrive twice on the ordinary path.
    /// Collapsing them here rather than at the observer means a SwiftUI view
    /// bound to this does not re-render for a state it is already in.
    private func publish(_ next: Presentation) {
        lock.lock()
        guard presentation != next else {
            lock.unlock()
            return
        }
        presentation = next
        let observer = self.observer
        lock.unlock()
        observer?(next)
    }

    private func reason(for error: SpawnError) -> String {
        switch error {
        case let .couldNotSpawn(detail): "Could not start the server: \(detail)"
        case let .pipeFailed(detail): "Could not read the server's output: \(detail)"
        }
    }
}
