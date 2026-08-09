import XCTest
import DossierRunners
@testable import DossierRunLifecycle

/// A child that records what was asked of it and never becomes a process.
private final class StubChild: SpawnedChild, @unchecked Sendable {
    let pid: Int32
    private let lock = NSLock()
    private var alive = true
    private(set) var groupTerminations = 0

    init(pid: Int32) { self.pid = pid }

    var isRunning: Bool {
        lock.lock(); defer { lock.unlock() }
        return alive
    }

    func terminateGroup(graceSeconds: TimeInterval) {
        lock.lock(); groupTerminations += 1; alive = false; lock.unlock()
    }
}

private final class StubSpawner: ProcessSpawning, @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [(OutputChannel, String) -> Void] = []
    private var exits: [(ProcessExit) -> Void] = []
    private(set) var invocations: [RunnerInvocation] = []
    private(set) var children: [StubChild] = []
    var throwOnSpawn: SpawnError?

    func spawn(
        _ invocation: RunnerInvocation,
        onLine: @escaping @Sendable (OutputChannel, String) -> Void,
        onExit: @escaping @Sendable (ProcessExit) -> Void
    ) throws -> SpawnedChild {
        lock.lock()
        invocations.append(invocation)
        let failure = throwOnSpawn
        lock.unlock()
        if let failure { throw failure }

        let child = StubChild(pid: Int32(2000 + invocations.count))
        lock.lock()
        lines.append(onLine)
        exits.append(onExit)
        children.append(child)
        lock.unlock()
        return child
    }

    func emit(_ line: String, channel: OutputChannel = .standardError) {
        lock.lock(); let handler = lines.last; lock.unlock()
        handler?(channel, line)
    }

    func finish(_ exit: ProcessExit) {
        lock.lock(); let handler = exits.last; lock.unlock()
        handler?(exit)
    }
}

private let planned: AppMCPHostPlan = {
    struct Locator: BinaryLocating {
        func locate(_ name: String) -> URL? { URL(fileURLWithPath: "/opt/homebrew/bin/\(name)") }
    }
    struct Existence: PathExistenceChecking {
        func exists(_ url: URL) -> Bool { true }
    }
    let settings = AppMCPHostSettings(
        cloudURL: "https://app.dossier.example",
        deviceCredential: "cred_ba9d0e1f2a3b4c5d6e7f8091a2b3c4d5",
        accessToken: "tok_1f2e3d4c5b6a79887766554433221100",
        port: 8788
    )
    // Force-unwrapped in a test fixture: a plan that cannot be built here means
    // the fixture is wrong, and failing loudly at construction is the point.
    return try! AppMCPHostPlan.plan(
        settings: settings,
        locator: Locator(),
        exists: Existence(),
        ambient: ["PATH": "/usr/bin:/bin", "HOME": "/Users/x"]
    ).get()
}()

final class AppMCPHostSupervisorTests: XCTestCase {
    func testStartsStartingAndOnlyReportsListeningWhenTheServerSaysSo() {
        let spawner = StubSpawner()
        let host = AppMCPHostSupervisor(spawner: spawner)

        XCTAssertEqual(host.state, .stopped)
        XCTAssertNoThrow(try host.start(planned).get())

        // A pid is not readiness. Node exists for the whole of module loading and
        // would still be there if the port were taken.
        XCTAssertEqual(host.state, .starting)

        spawner.emit("dossier-app-mcp 0.1.0 · app https://app.dossier.example · api https://app.dossier.example")
        XCTAssertEqual(host.state, .starting)

        spawner.emit("Listening on http://127.0.0.1:8788/mcp")
        XCTAssertEqual(host.state, .listening(endpoint: "http://127.0.0.1:8788/mcp"))
    }

    func testStartingATwiceRunningHostDoesNotSpawnASecondProcess() {
        let spawner = StubSpawner()
        let host = AppMCPHostSupervisor(spawner: spawner)

        XCTAssertNoThrow(try host.start(planned).get())
        XCTAssertNoThrow(try host.start(planned).get())
        // Two servers fighting for one port fail in a way that looks nothing
        // like its cause.
        XCTAssertEqual(spawner.invocations.count, 1)
    }

    func testStopTerminatesTheWHOLEGroup() {
        let spawner = StubSpawner()
        let host = AppMCPHostSupervisor(spawner: spawner)
        XCTAssertNoThrow(try host.start(planned).get())
        spawner.emit("Listening on http://127.0.0.1:8788/mcp")

        host.stop()

        // `npx` execs a Node process of its own; signalling only the launcher
        // leaves the server holding the port.
        XCTAssertEqual(spawner.children.last?.groupTerminations, 1)
        XCTAssertEqual(host.state, .stopped)
    }

    func testAConfigurationRefusalIsReportedAsOneRatherThanAsACrash() {
        let spawner = StubSpawner()
        let host = AppMCPHostSupervisor(spawner: spawner)
        XCTAssertNoThrow(try host.start(planned).get())

        spawner.emit("DOSSIER_CLOUD_URL is required. It is the Dossier deployment this server drives.")
        spawner.finish(ProcessExit(code: 78))

        guard case .failed(let reason) = host.state else {
            return XCTFail("expected a failure, got \(host.state)")
        }
        XCTAssertTrue(reason.contains("refused to start over its configuration"))
        // The tail carries the variable the server named, which is the whole
        // diagnostic value of an EX_CONFIG exit.
        XCTAssertTrue(reason.contains("DOSSIER_CLOUD_URL"))
    }

    func testASignalledExitSaysWhichSignal() {
        let spawner = StubSpawner()
        let host = AppMCPHostSupervisor(spawner: spawner)
        XCTAssertNoThrow(try host.start(planned).get())
        spawner.finish(ProcessExit(code: nil, signalName: "SIGKILL"))

        guard case .failed(let reason) = host.state else {
            return XCTFail("expected a failure, got \(host.state)")
        }
        XCTAssertTrue(reason.contains("SIGKILL"))
    }

    func testACleanExitIsStoppedRatherThanFailed() {
        let spawner = StubSpawner()
        let host = AppMCPHostSupervisor(spawner: spawner)
        XCTAssertNoThrow(try host.start(planned).get())
        spawner.finish(ProcessExit(code: 0))
        XCTAssertEqual(host.state, .stopped)
    }

    func testASpawnFailureIsAStatedReason() {
        let spawner = StubSpawner()
        spawner.throwOnSpawn = .couldNotSpawn("posix_spawn: No such file or directory")
        let host = AppMCPHostSupervisor(spawner: spawner)

        XCTAssertThrowsError(try host.start(planned).get())
        guard case .failed(let reason) = host.state else {
            return XCTFail("expected a failure, got \(host.state)")
        }
        XCTAssertTrue(reason.contains("Could not start the server"))
    }

    func testTheTranscriptIsBoundedAndKeepsTheNewestLines() {
        let spawner = StubSpawner()
        let host = AppMCPHostSupervisor(spawner: spawner)
        XCTAssertNoThrow(try host.start(planned).get())

        for index in 1...(AppMCPHostSupervisor.transcriptLimit + 25) {
            spawner.emit("line \(index)")
        }

        XCTAssertEqual(host.recentOutput.count, AppMCPHostSupervisor.transcriptLimit)
        XCTAssertEqual(host.recentOutput.last, "line \(AppMCPHostSupervisor.transcriptLimit + 25)")
        // A server failing in a loop must not grow this for the app's lifetime.
        XCTAssertEqual(host.recentOutput.first, "line 26")
    }

    func testTheTranscriptNeverCarriesTheCredential() {
        // Belt and braces on the plan's own guarantee: the server prints no
        // credential, and this is what would catch it if that ever changed —
        // because Settings shows these lines.
        let spawner = StubSpawner()
        let host = AppMCPHostSupervisor(spawner: spawner)
        XCTAssertNoThrow(try host.start(planned).get())
        spawner.emit("dossier-app-mcp 0.1.0 · app https://app.dossier.example")
        spawner.emit("Listening on http://127.0.0.1:8788/mcp")

        for line in host.recentOutput {
            XCTAssertFalse(line.contains("cred_"))
            XCTAssertFalse(line.contains("tok_"))
        }
    }

    func testEveryTransitionIsObservable() {
        let spawner = StubSpawner()
        let host = AppMCPHostSupervisor(spawner: spawner)
        let seen = Recorded()
        host.observeState { seen.append($0) }

        XCTAssertNoThrow(try host.start(planned).get())
        spawner.emit("Listening on http://127.0.0.1:8788/mcp")
        host.stop()

        XCTAssertEqual(
            seen.states,
            [.starting, .listening(endpoint: "http://127.0.0.1:8788/mcp"), .stopped]
        )
    }
}

private final class Recorded: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [AppMCPHostSupervisor.State] = []

    func append(_ state: AppMCPHostSupervisor.State) {
        lock.lock(); stored.append(state); lock.unlock()
    }

    var states: [AppMCPHostSupervisor.State] {
        lock.lock(); defer { lock.unlock() }
        return stored
    }
}
