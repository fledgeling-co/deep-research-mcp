import XCTest
import Darwin
import DossierRunners
@testable import DossierRunLifecycle

/// The one suite in this repo that spawns real processes, deliberately.
///
/// A fake spawner proves nothing about `posix_spawn`, and the entire value of
/// this feature is that a process genuinely runs, in its own group, and dies when
/// it is told to. Every binary used here is a POSIX utility present on any macOS
/// install — none is a model CLI, and none transmits anything anywhere.
final class SystemProcessSpawnerTests: XCTestCase {
    private func invocation(
        _ path: String,
        _ arguments: [String] = [],
        environment: [String: String] = ["PATH": "/usr/bin:/bin"]
    ) -> RunnerInvocation {
        RunnerInvocation(
            executableURL: URL(fileURLWithPath: path),
            arguments: arguments,
            environment: environment
        )
    }

    /// Runs a child to completion and returns everything it said plus how it ended.
    private func run(
        _ invocation: RunnerInvocation,
        timeout: TimeInterval = 10,
        beforeExit: ((SpawnedChild, @escaping (OutputChannel, String) -> Void) -> Void)? = nil
    ) throws -> (lines: [(OutputChannel, String)], exit: ProcessExit) {
        let finished = expectation(description: "child exited")
        let collected = Collector()

        let spawner = SystemProcessSpawner()
        let child = try spawner.spawn(
            invocation,
            onLine: { channel, line in collected.append(channel, line) },
            onExit: { exit in
                collected.setExit(exit)
                finished.fulfill()
            }
        )

        beforeExit?(child) { channel, line in collected.append(channel, line) }

        wait(for: [finished], timeout: timeout)
        return (collected.lines, try XCTUnwrap(collected.exit))
    }

    // MARK: - The happy path

    func testStdoutLinesArriveAndTheChildExitsZero() throws {
        let result = try run(invocation("/bin/echo", ["hello", "dossier"]))

        XCTAssertEqual(result.exit.code, 0)
        XCTAssertNil(result.exit.signalName)
        XCTAssertTrue(result.exit.succeeded)
        XCTAssertEqual(result.lines.map(\.1), ["hello dossier"])
        XCTAssertEqual(result.lines.map(\.0), [.standardOutput])
    }

    func testANonZeroExitIsReportedAsACodeAndNotAsASignal() throws {
        let result = try run(invocation("/usr/bin/false"))

        XCTAssertEqual(result.exit.code, 1)
        XCTAssertNil(result.exit.signalName)
        XCTAssertFalse(result.exit.succeeded)
    }

    func testStderrIsKeptApartFromStdout() throws {
        // `sh -c` here is a FIXTURE, not a product path: nothing in this feature
        // builds a command string, and `RunnerInvocation` has no initialiser that
        // would let it. This test needs a child that writes to both streams and
        // no POSIX utility does that on demand.
        let result = try run(invocation(
            "/bin/sh", ["-c", "echo to-stdout; echo to-stderr 1>&2"]
        ))

        let stdout = result.lines.filter { $0.0 == .standardOutput }.map(\.1)
        let stderr = result.lines.filter { $0.0 == .standardError }.map(\.1)
        XCTAssertEqual(stdout, ["to-stdout"])
        XCTAssertEqual(stderr, ["to-stderr"])
    }

    func testATrailingPartialLineIsFlushedRatherThanDropped() throws {
        // `printf` without a newline. A CLI that dies mid-sentence has usually
        // just printed the sentence saying why, and that is the text the
        // classifier needs.
        let result = try run(invocation("/usr/bin/printf", ["no trailing newline"]))

        XCTAssertEqual(result.lines.map(\.1), ["no trailing newline"])
    }

    // MARK: - The environment

    func testTheChildGetsExactlyTheEnvironmentItWasHanded() throws {
        let result = try run(invocation(
            "/usr/bin/env", [], environment: ["DOSSIER_ONLY_KEY": "1"]
        ))

        XCTAssertEqual(result.lines.map(\.1), ["DOSSIER_ONLY_KEY=1"])
        // The point of the assertion: this process's own environment holds far
        // more than one key, and none of it reached the child. `RunnerEnvironment`
        // composes an allowlist upstream and the spawner must not undo it.
        XCTAssertFalse(result.lines.map(\.1).contains { $0.hasPrefix("HOME=") })
    }

    func testStdinIsClosedSoAChildThatReadsItDoesNotHang() throws {
        // `cat` with no argument reads stdin for ever unless it is /dev/null.
        let result = try run(invocation("/bin/cat"), timeout: 5)

        XCTAssertEqual(result.exit.code, 0)
        XCTAssertTrue(result.lines.isEmpty)
    }

    // MARK: - The process group

    func testTheChildLeadsItsOwnProcessGroup() throws {
        let spawner = SystemProcessSpawner()
        let finished = expectation(description: "child exited")
        let child = try spawner.spawn(
            invocation("/bin/sleep", ["300"]),
            onLine: { _, _ in },
            onExit: { _ in finished.fulfill() }
        )

        // The property everything about cancelling rests on. pgid == pid means
        // `kill(-pid, …)` reaches the CLI and every process it starts.
        XCTAssertEqual(getpgid(child.pid), child.pid)

        child.terminateGroup(graceSeconds: 1)
        wait(for: [finished], timeout: 10)
        XCTAssertFalse(child.isRunning)
    }

    func testTerminatingReportsASignalRatherThanAnExitCode() throws {
        let spawner = SystemProcessSpawner()
        let finished = expectation(description: "child exited")
        let recorded = Collector()
        let child = try spawner.spawn(
            invocation("/bin/sleep", ["300"]),
            onLine: { _, _ in },
            onExit: { exit in
                recorded.setExit(exit)
                finished.fulfill()
            }
        )

        child.terminateGroup(graceSeconds: 1)
        wait(for: [finished], timeout: 10)

        let exit = try XCTUnwrap(recorded.exit)
        XCTAssertNil(exit.code)
        XCTAssertEqual(exit.signalName, "SIGTERM")
        XCTAssertTrue(exit.wasSignalled)
    }

    /// The defect this whole mechanism exists to prevent.
    ///
    /// A CLI runner is a Node program that spawns its own children. Killing only
    /// the parent leaves those children running against a provider, spending
    /// quota for a run the person stopped.
    func testAGrandchildDiesWithTheGroup() throws {
        let spawner = SystemProcessSpawner()
        let sawPid = expectation(description: "grandchild announced its pid")
        let collected = Collector()

        // Fixture again: `sh` forks a `sleep`, prints its pid, and waits. There
        // is no way to produce a grandchild without a shell, and the grandchild
        // is the whole point of the test.
        let child = try spawner.spawn(
            invocation("/bin/sh", ["-c", "sleep 300 & echo $!; wait"]),
            onLine: { _, line in
                collected.append(.standardOutput, line)
                if Int32(line.trimmingCharacters(in: .whitespaces)) != nil { sawPid.fulfill() }
            },
            onExit: { _ in }
        )

        wait(for: [sawPid], timeout: 10)
        let grandchild = try XCTUnwrap(
            Int32(collected.lines[0].1.trimmingCharacters(in: .whitespaces))
        )
        XCTAssertEqual(kill(grandchild, 0), 0, "the grandchild should be alive before the cancel")
        XCTAssertEqual(getpgid(grandchild), child.pid, "it should have inherited the child's group")

        child.terminateGroup(graceSeconds: 1)

        var alive = true
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if kill(grandchild, 0) != 0 && errno == ESRCH { alive = false; break }
            usleep(50_000)
        }
        XCTAssertFalse(alive, "the grandchild outlived the group it was killed with")
    }

    func testTerminatingAnAlreadyReapedChildSignalsNothing() throws {
        let result = try run(invocation("/bin/echo", ["done"]))
        XCTAssertEqual(result.exit.code, 0)

        // No assertion beyond "this does not signal a recycled pid" — which is
        // why `terminateGroup` checks `isRunning` first. Exercised here so a
        // future edit that drops the check fails under the sanitiser rather than
        // in somebody's session.
        let spawner = SystemProcessSpawner()
        let finished = expectation(description: "exited")
        let child = try spawner.spawn(
            invocation("/bin/echo", ["again"]),
            onLine: { _, _ in },
            onExit: { _ in finished.fulfill() }
        )
        wait(for: [finished], timeout: 10)
        XCTAssertFalse(child.isRunning)
        child.terminateGroup(graceSeconds: 0)
    }

    // MARK: - Failure to spawn

    func testAMissingExecutableThrowsRatherThanReportingAFailedRun() throws {
        let spawner = SystemProcessSpawner()
        XCTAssertThrowsError(
            try spawner.spawn(
                invocation("/nonexistent/dossier-not-a-binary"),
                onLine: { _, _ in },
                onExit: { _ in }
            )
        ) { error in
            guard case let SpawnError.couldNotSpawn(message) = error else {
                return XCTFail("expected couldNotSpawn, got \(error)")
            }
            XCTAssertTrue(message.contains("dossier-not-a-binary"))
        }
    }
}

/// Thread-safe accumulation. The handlers fire on background queues.
final class Collector: @unchecked Sendable {
    private let lock = NSLock()
    private var storedLines: [(OutputChannel, String)] = []
    private var storedExit: ProcessExit?

    func append(_ channel: OutputChannel, _ line: String) {
        lock.lock()
        storedLines.append((channel, line))
        lock.unlock()
    }

    func setExit(_ exit: ProcessExit) {
        lock.lock()
        storedExit = exit
        lock.unlock()
    }

    var lines: [(OutputChannel, String)] {
        lock.lock()
        defer { lock.unlock() }
        return storedLines
    }

    var exit: ProcessExit? {
        lock.lock()
        defer { lock.unlock() }
        return storedExit
    }
}
