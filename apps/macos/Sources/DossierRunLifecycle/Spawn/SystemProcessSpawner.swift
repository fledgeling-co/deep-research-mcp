import Darwin
import Dispatch
import Foundation
import DossierRunners

/// A child spawned by `SystemProcessSpawner`, and the group it leads.
///
/// `pgid == pid` by construction — see the spawner's comment on
/// `POSIX_SPAWN_SETPGROUP` — so `kill(-pid, …)` reaches the CLI *and* every
/// process it started.
public final class SystemSpawnedChild: SpawnedChild, @unchecked Sendable {
    public let pid: Int32
    private let lock = NSLock()
    private var reaped = false

    init(pid: Int32) { self.pid = pid }

    public var isRunning: Bool {
        lock.lock()
        defer { lock.unlock() }
        return !reaped
    }

    func markReaped() {
        lock.lock()
        reaped = true
        lock.unlock()
    }

    /// Signals the group, never the bare pid.
    ///
    /// The `isRunning` check is not tidiness. Once a child is reaped its pid is
    /// free for the kernel to reuse, and `kill(-pid, SIGKILL)` against a recycled
    /// one kills a process group that has nothing to do with this product.
    public func terminateGroup(graceSeconds: TimeInterval = 5) {
        guard isRunning else { return }
        kill(-pid, SIGTERM)

        // The deadline exists because a CLI that traps SIGTERM and hangs is
        // indistinguishable from one that is closing a connection politely, and
        // a cancel that never completes is a cancel that did not happen.
        DispatchQueue.global().asyncAfter(deadline: .now() + graceSeconds) { [weak self] in
            guard let self, self.isRunning else { return }
            kill(-self.pid, SIGKILL)
        }
    }
}

/// `posix_spawn`, and the two reasons it is not `Process`.
///
/// **The process group.** Foundation's `Process` exposes no way to put a child in
/// its own process group, and the parent-side alternative — `setpgid(pid, pid)`
/// straight after `run()` — races the child's `exec`. Cancelling a run correctly
/// is a property this product depends on, and it cannot rest on winning a race.
/// `POSIX_SPAWN_SETPGROUP` with a pgroup of `0` makes the child the leader of a
/// new group whose id is its own pid, before it has run a single instruction.
///
/// **The absolute path.** This spawns `posix_spawn`, never `posix_spawnp`. The
/// executable is the one `RunnerProbe` resolved and `RunnerGuard` re-probed; a
/// PATH search here would let a second binary of the same name — the exact hazard
/// `DOS-runners` exists to prevent — be found between the probe and the spawn.
///
/// The environment is the one it is handed and nothing else. It never falls back
/// to `ProcessInfo.processInfo.environment`, which on this app holds provider API
/// keys: `RunnerEnvironment` composed an allowlist upstream, and a fallback here
/// would quietly undo it.
public struct SystemProcessSpawner: ProcessSpawning {
    /// How long the reaper waits for the streams to drain after the child has
    /// exited.
    ///
    /// It is bounded rather than unbounded because a grandchild that inherited
    /// the pipe can hold the write end open after its parent is gone, and an
    /// unbounded wait would mean a finished run whose completion is never
    /// reported.
    private let drainTimeout: TimeInterval

    public init(drainTimeout: TimeInterval = 2) {
        self.drainTimeout = drainTimeout
    }

    public func spawn(
        _ invocation: RunnerInvocation,
        onLine: @escaping @Sendable (OutputChannel, String) -> Void,
        onExit: @escaping @Sendable (ProcessExit) -> Void
    ) throws -> SpawnedChild {
        let path = invocation.executableURL.path

        var outPipe: [Int32] = [-1, -1]
        var errPipe: [Int32] = [-1, -1]
        guard pipe(&outPipe) == 0 else {
            throw SpawnError.pipeFailed(String(cString: strerror(errno)))
        }
        guard pipe(&errPipe) == 0 else {
            close(outPipe[0]); close(outPipe[1])
            throw SpawnError.pipeFailed(String(cString: strerror(errno)))
        }

        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }

        // stdin is /dev/null, carried from `SystemVersionProbe`'s recorded
        // lesson: a CLI handed everything it needs in argv may still decide it
        // wants stdin, and an open pipe leaves it waiting on input nobody will
        // ever write.
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_adddup2(&actions, outPipe[1], 1)
        posix_spawn_file_actions_adddup2(&actions, errPipe[1], 2)
        // The read ends belong to this process. Leaving them open in the child
        // means the child holds them too, and the reader never sees EOF.
        posix_spawn_file_actions_addclose(&actions, outPipe[0])
        posix_spawn_file_actions_addclose(&actions, errPipe[0])
        posix_spawn_file_actions_addclose(&actions, outPipe[1])
        posix_spawn_file_actions_addclose(&actions, errPipe[1])

        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETPGROUP))
        // 0 means "a new group led by the child itself", which is what makes
        // `kill(-pid, …)` reach every process the CLI starts.
        posix_spawnattr_setpgroup(&attributes, 0)

        var argv: [UnsafeMutablePointer<CChar>?] = ([path] + invocation.arguments).map { strdup($0) }
        argv.append(nil)
        var envp: [UnsafeMutablePointer<CChar>?] = invocation.environment
            .map { strdup("\($0.key)=\($0.value)") }
        envp.append(nil)
        defer {
            for pointer in argv where pointer != nil { free(pointer) }
            for pointer in envp where pointer != nil { free(pointer) }
        }

        var pid: pid_t = 0
        let result = posix_spawn(&pid, path, &actions, &attributes, &argv, &envp)

        // The write ends are the child's now. Holding them here would keep the
        // pipe open for ever and the reader would never reach EOF.
        close(outPipe[1])
        close(errPipe[1])

        guard result == 0 else {
            close(outPipe[0])
            close(errPipe[0])
            throw SpawnError.couldNotSpawn("\(String(cString: strerror(result))) (\(path))")
        }

        let child = SystemSpawnedChild(pid: pid)
        let drained = DispatchGroup()
        read(outPipe[0], channel: .standardOutput, into: drained, onLine: onLine)
        read(errPipe[0], channel: .standardError, into: drained, onLine: onLine)
        reap(child, drained: drained, onExit: onExit)
        return child
    }

    /// Reads one fd to EOF, emitting whole lines.
    ///
    /// A trailing partial line is flushed at EOF rather than dropped: a CLI that
    /// dies mid-sentence has usually just printed the sentence that says why, and
    /// that is precisely the text `FailureClassifier` needs.
    private func read(
        _ descriptor: Int32,
        channel: OutputChannel,
        into group: DispatchGroup,
        onLine: @escaping @Sendable (OutputChannel, String) -> Void
    ) {
        group.enter()
        DispatchQueue.global(qos: .utility).async {
            defer {
                close(descriptor)
                group.leave()
            }
            var pending = Data()
            var buffer = [UInt8](repeating: 0, count: 16 * 1024)

            while true {
                let count = buffer.withUnsafeMutableBytes { raw -> Int in
                    Darwin.read(descriptor, raw.baseAddress, raw.count)
                }
                if count < 0 {
                    if errno == EINTR { continue }
                    break
                }
                if count == 0 { break }
                pending.append(contentsOf: buffer[0..<count])

                while let newline = pending.firstIndex(of: 0x0A) {
                    let line = pending[pending.startIndex..<newline]
                    pending = pending[pending.index(after: newline)...]
                    Self.emit(line, channel: channel, onLine: onLine)
                }
            }
            if !pending.isEmpty { Self.emit(pending, channel: channel, onLine: onLine) }
        }
    }

    /// Decodes lossily rather than dropping.
    ///
    /// A CLI writing a progress spinner emits bytes that are not valid UTF-8 in
    /// the middle of a line it also wrote words on, and losing the words to
    /// protect a decoder would lose the only record of what happened.
    private static func emit(
        _ bytes: Data,
        channel: OutputChannel,
        onLine: @escaping @Sendable (OutputChannel, String) -> Void
    ) {
        let text = String(decoding: bytes, as: UTF8.self)
            .trimmingCharacters(in: CharacterSet(charactersIn: "\r"))
        guard !text.isEmpty else { return }
        onLine(channel, text)
    }

    /// Waits for the child, then for its output, then reports — exactly once.
    ///
    /// The order matters. Reporting the exit before the streams drain delivers a
    /// failure without the line that explains it, and the terminal block then
    /// shows a run that stopped for no stated reason.
    private func reap(
        _ child: SystemSpawnedChild,
        drained: DispatchGroup,
        onExit: @escaping @Sendable (ProcessExit) -> Void
    ) {
        let timeout = drainTimeout
        DispatchQueue.global(qos: .utility).async {
            var status: Int32 = 0
            while waitpid(child.pid, &status, 0) < 0 && errno == EINTR { continue }
            child.markReaped()

            // Bounded: a grandchild holding the inherited write end can outlive
            // its parent, and an unbounded wait would mean a finished run whose
            // completion is never reported.
            _ = drained.wait(timeout: .now() + timeout)

            let exited = (status & 0x7F) == 0
            if exited {
                onExit(ProcessExit(code: (status >> 8) & 0xFF))
            } else {
                let signal = status & 0x7F
                onExit(ProcessExit(code: nil, signalName: ProcessExit.nameOfSignal(signal)))
            }
        }
    }
}
