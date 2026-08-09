import XCTest
import AppCore
import DossierRunners
@testable import DossierRunLifecycle

/// The caller `AppMCPHostSupervisor` did not have, tested without spawning
/// anything.
///
/// `DOS-app-mcp-publish` left the supervisor complete and uncalled. This is the
/// call site, and the two claims worth pinning are that the toggle is a
/// preference rather than a command, and that quitting stops the server — the
/// second because a Node process left holding port 8788 makes the next launch
/// fail to bind for a reason that looks nothing like the cause.
final class AppMCPHostControllerTests: XCTestCase {

    // MARK: - Doubles

    /// Records what it was asked to spawn and never starts a process.
    private final class FakeSpawner: ProcessSpawning, @unchecked Sendable {
        final class Child: SpawnedChild, @unchecked Sendable {
            let pid: Int32 = 4242
            var running = true
            var isRunning: Bool { running }
            var terminations = 0
            func terminateGroup(graceSeconds: TimeInterval) {
                terminations += 1
                running = false
            }
        }

        private let lock = NSLock()
        private var storage: [RunnerInvocation] = []
        private var children: [Child] = []
        private var onLine: (@Sendable (OutputChannel, String) -> Void)?
        var failWith: SpawnError?

        var invocations: [RunnerInvocation] {
            lock.lock(); defer { lock.unlock() }
            return storage
        }

        /// How many process GROUPS were terminated. `terminateGroup` rather than
        /// a signal to the parent is the supervisor's decision, and counting it
        /// here is what proves the wiring kept it.
        var terminated: Int {
            lock.lock(); defer { lock.unlock() }
            return children.reduce(0) { $0 + $1.terminations }
        }

        func spawn(
            _ invocation: RunnerInvocation,
            onLine: @escaping @Sendable (OutputChannel, String) -> Void,
            onExit: @escaping @Sendable (ProcessExit) -> Void
        ) throws -> SpawnedChild {
            if let failWith { throw failWith }
            let child = Child()
            lock.lock()
            storage.append(invocation)
            children.append(child)
            self.onLine = onLine
            lock.unlock()
            return child
        }

        /// Push the line the real server prints once its transport is up.
        func emitListening(port: Int = AppMCPHostPlan.defaultPort) {
            lock.lock(); let sink = onLine; lock.unlock()
            sink?(.standardError, "Listening on http://127.0.0.1:\(port)/mcp")
        }
    }

    private struct StubLocator: BinaryLocating {
        var found: Bool = true
        func locate(_ executableName: String) -> URL? {
            found ? URL(fileURLWithPath: "/usr/local/bin/\(executableName)") : nil
        }
    }

    private struct AlwaysExists: PathExistenceChecking {
        func exists(_ url: URL) -> Bool { true }
    }

    private func settings(agentMode: Bool) -> ShellSettings {
        ShellSettings(store: InMemoryKeyValueStore(bools: [ShellSettings.Key.agentMode: agentMode]))
    }

    private func hostSettings() -> AppMCPHostSettings {
        AppMCPHostSettings(
            cloudURL: "https://app.dossier.fledgeling.app",
            deviceCredential: "device-credential",
            accessToken: "agent-token"
        )
    }

    private func make(
        agentMode: Bool,
        spawner: FakeSpawner = FakeSpawner(),
        locator: StubLocator = StubLocator(),
        host: AppMCPHostSettings? = nil,
        settingsOverride: ShellSettings? = nil
    ) -> (AppMCPHostController, FakeSpawner, ShellSettings) {
        let prefs = settingsOverride ?? settings(agentMode: agentMode)
        let resolved = host ?? hostSettings()
        let controller = AppMCPHostController(
            supervisor: AppMCPHostSupervisor(spawner: spawner),
            settings: prefs,
            hostSettings: { .success(resolved) },
            locator: locator,
            existence: AlwaysExists()
        )
        return (controller, spawner, prefs)
    }

    // MARK: - A6: the preference decides, and nothing spawns until it says so

    func testAgentModeIsOffByDefaultAndSpawnsNothing() {
        let prefs = ShellSettings(store: InMemoryKeyValueStore())
        XCTAssertFalse(prefs.agentModeEnabled, "a capability that opens a port must be asked for")

        let (controller, spawner, _) = make(agentMode: false, settingsOverride: prefs)
        controller.apply()
        XCTAssertEqual(spawner.invocations.count, 0)
        XCTAssertEqual(controller.state, .off)
    }

    func testTurningThePreferenceOnStartsExactlyOneServer() {
        let (controller, spawner, _) = make(agentMode: true)
        controller.apply()
        XCTAssertEqual(spawner.invocations.count, 1)
        XCTAssertEqual(controller.state, .starting, "a pid is not readiness")
    }

    /// Idempotent in the direction that matters: a tick, a toggle and a stray
    /// call all land in the same place rather than fighting over one port.
    func testApplyingTwiceDoesNotStartASecondServer() {
        let (controller, spawner, _) = make(agentMode: true)
        controller.apply()
        controller.apply()
        controller.apply()
        XCTAssertEqual(spawner.invocations.count, 1)
    }

    func testItReachesListeningOnlyWhenTheServerSaysItIsListening() {
        let (controller, spawner, _) = make(agentMode: true)
        controller.apply()
        XCTAssertEqual(controller.state, .starting)

        spawner.emitListening()
        XCTAssertEqual(
            controller.state,
            .listening(endpoint: "http://127.0.0.1:\(AppMCPHostPlan.defaultPort)/mcp")
        )
        XCTAssertTrue(controller.state.isRunning)
    }

    func testTurningThePreferenceOffStopsTheServer() {
        let prefs = settings(agentMode: true)
        let (controller, spawner, _) = make(agentMode: true, settingsOverride: prefs)
        controller.apply()
        spawner.emitListening()

        prefs.agentModeEnabled = false
        controller.apply()

        XCTAssertEqual(spawner.terminated, 1, "the process group was not terminated")
        XCTAssertEqual(controller.state, .off)
    }

    // MARK: - A7: quitting stops it

    func testStopTerminatesTheGroupAndIsSafeToCallTwice() {
        let (controller, spawner, _) = make(agentMode: true)
        controller.apply()
        controller.stop()
        controller.stop()
        XCTAssertEqual(spawner.terminated, 1, "the second stop had nothing to stop and did nothing")
        XCTAssertEqual(controller.state, .off)
    }

    /// `terminateGroup` rather than a signal to the parent, which is the
    /// supervisor's decision and this asserts it survives the wiring: `npx`
    /// execs a Node process of its own, and killing only the launcher leaves
    /// the server holding the port.
    func testStoppingUsesTheGroupTerminationTheSupervisorChose() {
        let (controller, spawner, _) = make(agentMode: true)
        controller.apply()
        controller.stop()
        XCTAssertEqual(spawner.terminated, 1)
    }

    // MARK: - Refusals are sentences

    func testAMissingCredentialIsRefusedWithThePlannersOwnSentence() {
        let controller = AppMCPHostController(
            supervisor: AppMCPHostSupervisor(spawner: FakeSpawner()),
            settings: settings(agentMode: true),
            hostSettings: { .failure(.credentialMissing) },
            locator: StubLocator(),
            existence: AlwaysExists()
        )
        controller.apply()
        XCTAssertEqual(
            controller.state,
            .unavailable(reason: AppMCPHostRefusal.credentialMissing.message)
        )
        XCTAssertFalse(controller.state.isRunning)
    }

    // MARK: - DOS-macos-credential — the credential decides, and says which way

    private func endpoint() -> String { "https://app.dossier.fledgeling.app" }

    func testWithNoCredentialTheRowSaysThereIsNoneRatherThanThatItWasRefused() {
        let credential = DeviceCredential.stub(nil)
        let resolved = AppMCPHostController.hostSettings(credential: credential, endpoint: endpoint)
        XCTAssertEqual(resolved, .failure(.credentialMissing))
    }

    /// "There isn't one" and "the fleet turned this one down" are different facts,
    /// and only one of them is fixed by pairing a Mac that thinks it is paired.
    func testARejectedCredentialGetsItsOwnSentence() {
        let credential = DeviceCredential.stub("dev_abc")
        credential.reject()

        let resolved = AppMCPHostController.hostSettings(credential: credential, endpoint: endpoint)

        XCTAssertEqual(resolved, .failure(.credentialRejected))
        XCTAssertNotEqual(
            AppMCPHostRefusal.credentialRejected.message,
            AppMCPHostRefusal.credentialMissing.message
        )
    }

    func testWithACredentialTheSettingsCarryItAndAMintedToken() throws {
        let credential = DeviceCredential.stub("dev_abc")

        let resolved = AppMCPHostController.hostSettings(credential: credential, endpoint: endpoint)

        let settings = try resolved.get()
        XCTAssertEqual(settings.deviceCredential, "dev_abc")
        XCTAssertEqual(settings.cloudURL, "https://app.dossier.fledgeling.app")
        XCTAssertFalse(settings.accessToken.isEmpty, "the plan refuses on a missing token next")
        // Stable, so the snippet somebody pasted a minute ago still works.
        XCTAssertEqual(
            try AppMCPHostController.hostSettings(credential: credential, endpoint: endpoint)
                .get().accessToken,
            settings.accessToken
        )
    }

    /// The whole point of the item: with a credential the server actually starts.
    func testWithACredentialAgentModeSpawnsAServer() throws {
        let credential = DeviceCredential.stub("dev_abc")
        let spawner = FakeSpawner()
        let controller = AppMCPHostController(
            supervisor: AppMCPHostSupervisor(spawner: spawner),
            settings: settings(agentMode: true),
            hostSettings: {
                AppMCPHostController.hostSettings(credential: credential, endpoint: self.endpoint)
            },
            locator: StubLocator(),
            existence: AlwaysExists()
        )

        controller.apply()

        XCTAssertTrue(controller.state.isRunning, "state: \(controller.state)")
        XCTAssertEqual(spawner.invocations.count, 1)
        // Never on the command line: argv is readable by any process this user
        // owns through `ps`.
        XCTAssertFalse(
            spawner.invocations.first?.arguments.contains("dev_abc") ?? true
        )
        controller.stop()
    }

    /// Unpairing puts the row back to the sentence it had before anybody paired.
    func testUnpairingReturnsTheRowToTheNoCredentialSentence() {
        let credential = DeviceCredential.stub("dev_abc")
        let controller = AppMCPHostController(
            supervisor: AppMCPHostSupervisor(spawner: FakeSpawner()),
            settings: settings(agentMode: true),
            hostSettings: {
                AppMCPHostController.hostSettings(credential: credential, endpoint: self.endpoint)
            },
            locator: StubLocator(),
            existence: AlwaysExists()
        )
        controller.apply()
        XCTAssertTrue(controller.state.isRunning)

        controller.stop()
        credential.clear()
        controller.apply()

        XCTAssertEqual(
            controller.state,
            .unavailable(reason: AppMCPHostRefusal.credentialMissing.message)
        )
    }

    func testNoNodeOnThePathIsRefusedAndSaysWhatToDo() {
        let (controller, spawner, _) = make(agentMode: true, locator: StubLocator(found: false))
        controller.apply()
        guard case let .unavailable(reason) = controller.state else {
            return XCTFail("planned a host with no npx: \(controller.state)")
        }
        XCTAssertEqual(reason, AppMCPHostRefusal.npxMissing.message)
        XCTAssertTrue(reason.contains("Node"), "the reason is the actionable part")
        XCTAssertEqual(spawner.invocations.count, 0)
    }

    func testASpawnFailureBecomesAStatedReasonRatherThanASilentOff() {
        let spawner = FakeSpawner()
        spawner.failWith = .couldNotSpawn("no such file")
        let (controller, _, _) = make(agentMode: true, spawner: spawner)
        controller.apply()
        guard case let .unavailable(reason) = controller.state else {
            return XCTFail("a failed spawn read as \(controller.state)")
        }
        XCTAssertTrue(reason.contains("no such file"))
    }

    /// A refusal must not latch: fixing the cause and toggling again has to be
    /// able to start, or the only route out is a relaunch.
    func testARefusalDoesNotLatchAndARetryCanStart() {
        let prefs = settings(agentMode: true)
        let spawner = FakeSpawner()
        spawner.failWith = .couldNotSpawn("transient")
        let (controller, _, _) = make(agentMode: true, spawner: spawner, settingsOverride: prefs)
        controller.apply()
        XCTAssertFalse(controller.state.isRunning)

        spawner.failWith = nil
        controller.apply()
        XCTAssertEqual(spawner.invocations.count, 1)
        XCTAssertEqual(controller.state, .starting)
    }

    // MARK: - What goes on the command line

    /// The plan's rule, asserted at the call site as well as in its own suite:
    /// argv on macOS is readable through `ps` by any process the user owns, so a
    /// credential on one is a credential handed to everything else running as
    /// that user.
    func testNeitherTheCredentialNorTheTokenIsOnTheCommandLine() {
        let (controller, spawner, _) = make(agentMode: true)
        controller.apply()
        let argv = try? XCTUnwrap(spawner.invocations.first).arguments.joined(separator: " ")
        XCTAssertNotNil(argv)
        XCTAssertFalse(argv?.contains("device-credential") ?? true)
        XCTAssertFalse(argv?.contains("agent-token") ?? true)
        XCTAssertTrue(argv?.contains("--host 127.0.0.1") ?? false, "not bound to loopback")
    }

    /// One notification per actual change. Both this controller and the
    /// supervisor announce a transition, so without the collapse in `publish`
    /// an observer sees `.starting` and `.off` twice each.
    func testTheObserverIsToldEveryTransitionExactlyOnce() {
        let (controller, spawner, _) = make(agentMode: true)
        let seen = Recorder()
        controller.observe { state in seen.append(state) }
        controller.apply()
        spawner.emitListening()
        controller.stop()

        XCTAssertEqual(
            seen.values,
            [
                .starting,
                .listening(endpoint: "http://127.0.0.1:\(AppMCPHostPlan.defaultPort)/mcp"),
                .off,
            ]
        )
    }

    private final class Recorder: @unchecked Sendable {
        private let lock = NSLock()
        private var storage: [AppMCPHostController.Presentation] = []
        var values: [AppMCPHostController.Presentation] {
            lock.lock(); defer { lock.unlock() }
            return storage
        }
        func append(_ value: AppMCPHostController.Presentation) {
            lock.lock(); storage.append(value); lock.unlock()
        }
    }
}
