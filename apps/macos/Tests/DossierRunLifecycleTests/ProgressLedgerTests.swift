import XCTest
import AppCore
import DossierKit
@testable import DossierRunLifecycle

/// The decision half of progress reporting, asserted with no network and no
/// clock — the same arrangement `RunStoreTests` has with the engine.
final class ProgressLedgerTests: XCTestCase {

    private let t0 = 1_700_000_000_000

    private func record(
        id: String = "run-1",
        members: [RunRecord.Member],
        startedAt: Int? = nil,
        lastProgressAt: Int? = nil,
        finishedAt: Int? = nil,
        cancelledAt: Int? = nil
    ) -> RunRecord {
        RunRecord(
            id: id,
            startedAt: startedAt ?? t0,
            finishedAt: finishedAt,
            lastProgressAt: lastProgressAt ?? t0,
            cancelledAt: cancelledAt,
            members: members
        )
    }

    private func member(
        _ id: String,
        _ state: MemberState,
        label: String = "",
        failure: FailureClass? = nil,
        detail: String = "",
        attempt: Int = 0
    ) -> RunRecord.Member {
        RunRecord.Member(
            id: id, label: label.isEmpty ? id : label, state: state,
            failure: failure, attempt: attempt, detail: detail
        )
    }

    /// One reporting pass that actually delivered: what was owed, marked sent.
    ///
    /// The ledger's whole split is owed-versus-sent, so a test that only asked
    /// what was owed would never notice a report that is owed for ever.
    @discardableResult
    private func delivered(
        _ ledger: ProgressLedger, _ records: [RunRecord], now: Int
    ) -> [RunProgressReport] {
        let owed = ledger.reports(for: records, now: now)
        owed.forEach(ledger.recordSent)
        return owed
    }

    // MARK: - A1 / A2 — a change is reported, and nothing else is

    func testAMemberThatAdvancesProducesOneReportCarryingTheWholePanel() {
        let ledger = ProgressLedger()
        let first = record(members: [member("claudeOpus", .running), member("codex", .pending)])

        let initial = delivered(ledger, [first], now: t0)
        XCTAssertEqual(initial.count, 1, "a run never reported is reported")
        XCTAssertEqual(initial.first?.members.count, 2)

        let advanced = record(members: [member("claudeOpus", .done), member("codex", .pending)])
        let second = ledger.reports(for: [advanced], now: t0 + 5_000)

        XCTAssertEqual(second.count, 1)
        // Whole, not incremental: the member that did not move is in the report
        // too, so a dropped post costs freshness and never correctness.
        XCTAssertEqual(second.first?.members.map(\.id), ["claudeOpus", "codex"])
        XCTAssertEqual(second.first?.members.first?.state, .done)
    }

    func testATickWhereNothingChangedProducesNoReport() {
        let ledger = ProgressLedger()
        let live = record(members: [member("claudeOpus", .running)])

        XCTAssertEqual(delivered(ledger, [live], now: t0).count, 1)
        XCTAssertEqual(delivered(ledger, [live], now: t0 + 5_000).count, 0)
        XCTAssertEqual(delivered(ledger, [live], now: t0 + 10_000).count, 0)
    }

    func testEveryReportedFieldCanTriggerAReport() {
        // Equality is synthesised over `Member`'s stored properties, so this
        // asserts the property that matters: a field the route carries is a
        // field that can move the run forward.
        let cases: [(String, RunRecord.Member)] = [
            ("state", member("m", .done)),
            ("label", member("m", .running, label: "claude-cli")),
            ("failure", member("m", .running, failure: .transient)),
            ("detail", member("m", .running, detail: "18 findings · 14 domains")),
            ("attempt", member("m", .running, attempt: 2)),
        ]

        for (field, changed) in cases {
            let ledger = ProgressLedger()
            let base = record(members: [member("m", .running)])
            XCTAssertEqual(delivered(ledger, [base], now: t0).count, 1)
            XCTAssertEqual(
                delivered(ledger, [record(members: [changed])], now: t0 + 5_000).count, 1,
                "a change to \(field) must be reportable"
            )
        }
    }

    // MARK: - The launch burst

    func testARunAlreadySettledBeforeThisProcessSawItIsAdoptedSilently() {
        let ledger = ProgressLedger()
        let history = record(
            id: "old", members: [member("claudeOpus", .done)],
            startedAt: t0 - 86_400_000, lastProgressAt: t0 - 86_400_000,
            finishedAt: t0 - 86_400_000
        )

        XCTAssertEqual(
            ledger.reports(for: [history], now: t0).count, 0,
            "a journal full of finished runs must not become a burst of posts at launch"
        )
    }

    func testAdoptionIsSilenceRatherThanSuppressionSoALiveRunStillReports() {
        let ledger = ProgressLedger()
        let settled = record(id: "old", members: [member("m", .done)], finishedAt: t0 - 1_000)
        let live = record(id: "new", members: [member("m", .running)])

        let owed = ledger.reports(for: [settled, live], now: t0)
        XCTAssertEqual(owed.map(\.runId), ["new"])
    }

    func testARunAwaitingAnAnswerIsNotTreatedAsSettled() {
        // It cannot progress without a person, but a person is exactly what may
        // arrive. Adopting it silently would mean the phone never hears that the
        // answer landed and the panel moved again.
        let ledger = ProgressLedger()
        var waiting = record(members: [member("m", .running)])
        waiting.openQuestion = StatusSnapshot.RunQuestion(
            id: "q1", ordinal: 1, total: 1, prompt: "Which vendors?"
        )

        XCTAssertEqual(ledger.reports(for: [waiting], now: t0).count, 1)
    }

    // MARK: - A6 — the 404 that must not repeat

    func testADisownedRunIsNeverReportedAgainHoweverMuchItChanges() {
        let ledger = ProgressLedger()
        let live = record(members: [member("m", .running)])
        XCTAssertEqual(delivered(ledger, [live], now: t0).count, 1)

        ledger.disown("run-1")

        for step in 1...5 {
            let moved = record(members: [member("m", .running, detail: "step \(step)")])
            XCTAssertEqual(
                delivered(ledger, [moved], now: t0 + step * 5_000).count, 0,
                "a run the cloud does not have must not be posted every five seconds"
            )
        }
        XCTAssertEqual(ledger.disownedRunIds, ["run-1"])
    }

    // MARK: - Bounds

    func testARunWithNoMembersIsNeitherSentNorRemembered() {
        // `ProgressDto` requires at least one member, so a report with none
        // would be a guaranteed 400.
        let ledger = ProgressLedger()
        XCTAssertEqual(delivered(ledger, [record(members: [])], now: t0).count, 0)

        let arrived = record(members: [member("m", .pending)])
        XCTAssertEqual(delivered(ledger, [arrived], now: t0 + 5_000).count, 1)
    }

    func testALabelAndDetailAreTruncatedToWhatTheRouteAccepts() {
        let ledger = ProgressLedger()
        let noisy = record(members: [
            member(
                "m", .running,
                label: String(repeating: "x", count: 400),
                detail: String(repeating: "y", count: 40_000)
            )
        ])

        let reported = ledger.reports(for: [noisy], now: t0).first?.members.first
        XCTAssertEqual(reported?.label.count, RunProgressReport.Member.labelLimit)
        XCTAssertEqual(reported?.detail.count, RunProgressReport.Member.detailLimit)
    }

    func testAnEmptyLabelBecomesTheIdRatherThanFailingValidationForThePanel() {
        let ledger = ProgressLedger()
        let unlabelled = RunRecord.Member(id: "claudeOpus", label: "", state: .running)
        let reported = ledger.reports(for: [record(members: [unlabelled])], now: t0)
            .first?.members.first

        XCTAssertEqual(reported?.label, "claudeOpus")
    }

    func testMemoryOfARunThatLeftTheJournalIsReleased() {
        let ledger = ProgressLedger()
        let gone = record(id: "gone", members: [member("m", .running)])
        XCTAssertEqual(delivered(ledger, [gone], now: t0).count, 1)

        _ = delivered(ledger, [], now: t0 + 5_000)

        // Re-reported rather than silently remembered: it is a run this ledger
        // no longer knows, which is the honest state after it was pruned.
        XCTAssertEqual(delivered(ledger, [gone], now: t0 + 10_000).count, 1)
    }

    // MARK: - Owed is not sent

    func testAReportThatWasNeverSentIsStillOwedOnTheNextPass() {
        // The rate limiter can hold one back, and the ledger must not have
        // already congratulated itself. A run that settled on the tick the
        // ceiling was full would otherwise never report the terminal members
        // that end its Live Activity — the exact failure this feature exists to
        // remove, reintroduced one layer down.
        let ledger = ProgressLedger()
        let settling = record(members: [member("m", .done)], finishedAt: t0)

        // Seen live first, so it is not adopted as history.
        delivered(ledger, [record(members: [member("m", .running)])], now: t0 - 5_000)

        XCTAssertEqual(ledger.reports(for: [settling], now: t0).count, 1)
        XCTAssertEqual(
            ledger.reports(for: [settling], now: t0 + 5_000).count, 1,
            "a report nobody sent is still owed"
        )

        delivered(ledger, [settling], now: t0 + 10_000)
        XCTAssertEqual(ledger.reports(for: [settling], now: t0 + 15_000).count, 0)
    }

    func testRecordingASendForADisownedRunChangesNothing() {
        let ledger = ProgressLedger()
        let live = record(members: [member("m", .running)])
        let owed = ledger.reports(for: [live], now: t0)
        ledger.disown("run-1")
        owed.forEach(ledger.recordSent)

        XCTAssertEqual(ledger.reports(for: [live], now: t0 + 5_000).count, 0)
    }
}
