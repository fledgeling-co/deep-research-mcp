import Foundation

/// The Live Activity's content, as a plain value.
///
/// ActivityKit does not exist on macOS, so an `ActivityAttributes` conformance
/// cannot live in this package and be compiled by `swift test`. The *payload*
/// can, and it is the part with decisions in it: what each presentation says,
/// and whether the run is still going. The iOS target declares the
/// `ActivityAttributes` conformance around this type, so there is one definition
/// of the content and the platform-specific wrapper is four lines.
///
/// It is `Codable`, `Hashable` and `Sendable` because that is what
/// `ActivityAttributes.ContentState` requires, and getting it wrong is a compile
/// error on the phone rather than something to discover at runtime.
public struct DossierActivityState: Codable, Hashable, Sendable {
    public let runId: String
    public let title: String
    public let machine: String
    /// Seconds. The renderer turns it into `12:04`; a Live Activity can also
    /// drive a system timer from `startedAt`, and both read the same number.
    public let elapsed: TimeInterval
    public let startedAt: Date
    public let running: Int
    public let done: Int
    public let retrying: Int
    /// `~$3–7 estimated · panel of 5`. A band, never a quote.
    public let costLine: String?
    /// Nil while the run is live; set once it has stopped, and the reason it
    /// stopped is in the text.
    public let terminalNote: String?
    public let isLive: Bool

    public init(
        runId: String, title: String, machine: String, elapsed: TimeInterval,
        startedAt: Date, running: Int, done: Int, retrying: Int,
        costLine: String?, terminalNote: String?, isLive: Bool
    ) {
        self.runId = runId
        self.title = title
        self.machine = machine
        self.elapsed = elapsed
        self.startedAt = startedAt
        self.running = running
        self.done = done
        self.retrying = retrying
        self.costLine = costLine
        self.terminalNote = terminalNote
        self.isLive = isLive
    }

    public var progress: RunProgressView {
        RunProgressView(elapsed: elapsed, running: running, done: done, retrying: retrying)
    }

    /// The content for whatever the snapshot currently says, or nil when there
    /// is nothing to show an Activity for.
    public static func from(_ snapshot: WidgetSnapshot, at date: Date) -> DossierActivityState? {
        guard let entry = WidgetEntries.activity(snapshot, presentation: .lockScreen, at: date),
              let run = snapshot.liveRun ?? snapshot.lastSettledRun
        else { return nil }

        let progress = WidgetEntries.runBlock(snapshot, at: date)?.progress
            ?? run.progress(at: date)

        return DossierActivityState(
            runId: run.id,
            title: run.title,
            machine: snapshot.machineName,
            elapsed: progress.elapsed,
            startedAt: run.startedAt,
            running: progress.running,
            done: progress.done,
            retrying: progress.retrying,
            costLine: entry.costBand,
            terminalNote: entry.terminalNote,
            isLive: entry.dot == .live
        )
    }

    public var dot: DotState {
        if isLive { return .live }
        return terminalNote == "Report ready" ? .ok : .warn
    }

    /// `Dossier · running on Studio Mac` / `Dossier · stopped`.
    public var eyebrow: String {
        isLive ? "Dossier · running on \(machine)" : "Dossier · stopped"
    }
}
