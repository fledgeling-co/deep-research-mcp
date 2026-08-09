import Foundation
import AppCore

/// The raw output of one panel member, on disk, bounded.
///
/// ## Why this is not the journal
///
/// The brief asks what the run store does with a multi-megabyte transcript. The
/// answer is that it keeps it *here*, and keeps something much smaller in the
/// journal.
///
/// `RunEngine.commit` reloads and replays a run's whole journal on every append —
/// correct for durability, quadratic in event count. A CLI emitting two hundred
/// lines a second would turn a one-hour run into millions of replays, and every
/// one of those lines would also ride into `status.json`, which the shell re-reads
/// on a five-second timer. So the transcript is a file the engine never reads and
/// the journal gets a coalesced line instead.
///
/// The ceiling is real rather than nominal. A 60-minute panel run left unbounded
/// fills a disk, and a run store that filled a disk would take every *other* run's
/// journal with it.
public final class RunTranscript: @unchecked Sendable {
    /// Eight mebibytes per member. Roughly a hundred thousand lines of CLI
    /// output — far more than anyone reads, far less than anyone notices.
    public static let defaultMaxBytes = 8 * 1024 * 1024

    private let paths: RunStorePaths
    private let maxBytes: Int
    private let lock = NSLock()
    private var sinks: [String: Sink] = [:]

    private final class Sink {
        let handle: FileHandle
        var written: Int
        var capped = false

        init(handle: FileHandle, written: Int) {
            self.handle = handle
            self.written = written
        }
    }

    public init(paths: RunStorePaths = RunStorePaths(), maxBytes: Int = RunTranscript.defaultMaxBytes) {
        self.paths = paths
        self.maxBytes = maxBytes
    }

    /// `~/.dossier/runs/<runId>/<memberId>.log`, or nil if either id is malformed.
    ///
    /// A member id is constrained by the same rule as a run id, and for the same
    /// reason: both become path components, and a member id arriving over the wire
    /// with `../` in it would otherwise write a log outside the store (CP §4 A03).
    public func url(runId: String, memberId: String) -> URL? {
        guard RunStorePaths.isWellFormedRunId(memberId),
              let directory = paths.directory(for: runId) else { return nil }
        return directory.appendingPathComponent("\(memberId).log", isDirectory: false)
    }

    /// Appends one line. Silent on failure by design: a transcript that cannot be
    /// written is a lost convenience, and throwing here would turn it into a lost
    /// run.
    ///
    /// Lines from stderr carry a `[stderr]` marker. That marker is this feature's,
    /// not the CLI's — it is added because a transcript that interleaves both
    /// streams without saying which is which is unreadable exactly where it
    /// matters, at the point something went wrong.
    public func append(_ line: String, channel: OutputChannel, runId: String, memberId: String) {
        lock.lock()
        defer { lock.unlock() }

        let key = "\(runId)/\(memberId)"
        guard let sink = sink(key: key, runId: runId, memberId: memberId), !sink.capped else { return }

        let text = channel == .standardError ? "[stderr] \(line)\n" : "\(line)\n"
        guard let data = text.data(using: .utf8) else { return }

        if sink.written + data.count > maxBytes {
            let notice = "[dossier] transcript truncated at \(maxBytes / (1024 * 1024)) MiB — "
                + "the run continues, and the journal keeps its last \(RunRecord.maxLines) lines\n"
            try? sink.handle.write(contentsOf: Data(notice.utf8))
            try? sink.handle.synchronize()
            sink.capped = true
            return
        }

        do {
            try sink.handle.write(contentsOf: data)
            sink.written += data.count
        } catch {
            sink.capped = true
        }
    }

    /// Closes this member's handle. Safe to call twice, and safe not to call at
    /// all — the handle closes when the process does.
    public func finish(runId: String, memberId: String) {
        lock.lock()
        defer { lock.unlock() }
        let key = "\(runId)/\(memberId)"
        guard let sink = sinks.removeValue(forKey: key) else { return }
        try? sink.handle.synchronize()
        try? sink.handle.close()
    }

    /// Everything written for this member so far, for a caller that wants to read
    /// one back. Nothing in the product does yet — see the spec's deferred §5.
    public func read(runId: String, memberId: String) -> String? {
        guard let url = url(runId: runId, memberId: memberId),
              let data = try? Data(contentsOf: url) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// Opens on first use and **appends**, never truncates: a member that is
    /// retried is the same member continuing, and a retry that erased the record
    /// of the attempt before it would delete the evidence of why it retried.
    private func sink(key: String, runId: String, memberId: String) -> Sink? {
        if let existing = sinks[key] { return existing }
        guard let url = url(runId: runId, memberId: memberId),
              let directory = paths.directory(for: runId) else { return nil }

        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: url.path) {
            FileManager.default.createFile(atPath: url.path, contents: nil)
        }
        guard let handle = try? FileHandle(forWritingTo: url) else { return nil }
        let offset = (try? handle.seekToEnd()).map(Int.init) ?? 0

        let sink = Sink(handle: handle, written: offset)
        sinks[key] = sink
        return sink
    }
}
