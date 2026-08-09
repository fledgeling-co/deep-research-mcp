import Foundation
import DossierKit

/// What has already been said about each run, so the host says a thing once.
///
/// `RunHost.tick` fires every five seconds whether or not anything moved.
/// Posting on every tick would spend the route's allowance describing a run that
/// has not changed — and `lastProgressAt`, the number the server's stall
/// watchdog measures against, would then be moved by reports that carry no news,
/// which is a watchdog that cannot fire.
///
/// So this is a pure decision over records and memory. It performs no IO, knows
/// no clock beyond the one it is handed, and returns the reports that are owed.
public final class ProgressLedger {

    /// The last member set reported for a run, keyed by run id.
    private var reported: [String: [RunProgressReport.Member]] = [:]

    /// Runs the cloud has said it does not have. Never posted again for the life
    /// of the process.
    ///
    /// Not pruned, unlike `reported`: forgetting a disowned run would let it be
    /// re-posted the moment it changed, which is the every-five-seconds 404 loop
    /// this exists to prevent. It grows only with runs actually attempted.
    private var disowned: Set<String> = []

    public init() {}

    public var disownedRunIds: Set<String> { disowned }

    /// Stop reporting this run. Called on a 404.
    public func disown(_ runId: String) {
        disowned.insert(runId)
        reported.removeValue(forKey: runId)
    }

    /// The reports owed for these records, now.
    ///
    /// **Owed, not sent.** Nothing here is remembered as reported — that is
    /// `recordSent` — and the split is load-bearing. A report the rate limiter
    /// holds back has not been said, and a ledger that recorded it at the point
    /// of decision would forget it for ever: a run that settled on the tick the
    /// ceiling was full would never report its terminal members, and the Live
    /// Activity this feature exists to end would never end.
    ///
    /// Three rules, in order:
    ///
    /// 1. A disowned run yields nothing, ever.
    /// 2. A run this ledger has never seen **that is already settled** is
    ///    adopted silently — its members are remembered and nothing is sent.
    ///    Without this, every historical run in the journal would be posted on
    ///    the first tick after launch, which is a burst proportional to how long
    ///    the product has been used. It is the same judgement
    ///    `ActivityLifecycle.directive` makes: a run that had already settled
    ///    before the host ever saw it needs nothing done about it.
    /// 3. Otherwise, a member set that differs from the last one **sent** is
    ///    owed whole. Whole rather than incremental so that a dropped report
    ///    costs freshness and never correctness — the server merges by member id.
    public func reports(for records: [RunRecord], now: Int) -> [RunProgressReport] {
        var owed: [RunProgressReport] = []
        var live: Set<String> = []

        for record in records where !disowned.contains(record.id) {
            live.insert(record.id)
            let members = record.members.map(RunProgressReport.Member.init)
            // A run with no members has nothing the route would accept —
            // `ProgressDto` requires at least one — so it is neither sent nor
            // remembered as sent.
            if members.isEmpty { continue }

            let seenBefore = reported[record.id] != nil
            if !seenBefore && Self.isSettled(record, now: now) {
                reported[record.id] = members
                continue
            }

            guard reported[record.id] != members else { continue }
            owed.append(RunProgressReport(runId: record.id, members: members))
        }

        // A run that has left the journal cannot change again. Keeping its last
        // report would grow this map for the life of the process.
        reported = reported.filter { live.contains($0.key) }
        return owed
    }

    /// This report went out. Recorded on **send**, not on delivery.
    ///
    /// A report that left and came back 500 is not re-sent on a loop:
    /// `DOS-push-transport` §9.3 refused a retry queue for this class, and a
    /// report re-sent every five seconds until it succeeds is that queue with no
    /// bound. The next change reports whole, which is what makes losing one cost
    /// freshness rather than truth.
    public func recordSent(_ report: RunProgressReport) {
        guard !disowned.contains(report.runId) else { return }
        reported[report.runId] = report.members
    }

    /// Whether a run can still change on its own.
    ///
    /// A total switch with no default, so a new `RunState` case is a compile
    /// error here rather than a silently mis-classified run — the same
    /// discipline `StatusProjection.shellState` applies to the same enum.
    /// `awaitingAnswer` is deliberately NOT settled: it is blocked on a person
    /// and will move again when one answers.
    static func isSettled(_ record: RunRecord, now: Int) -> Bool {
        switch record.decision(now: now).state {
        case .done, .failed, .cancelled, .stalled:
            return true
        case .running, .retrying, .awaitingAnswer, .paused:
            return false
        }
    }
}
