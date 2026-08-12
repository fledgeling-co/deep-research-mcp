import XCTest
import DossierKit
@testable import DossierRunLifecycle

/// The generated title and one-line summary, on the macOS side.
///
/// Two things are proved here and they are different claims. That a pair which
/// arrives is carried onto the record and is legible as the same row; and that
/// a run which never receives one still ends up labelled, with a sentence that
/// is true about what actually happened rather than a plausible one.
///
/// Nothing in these tests calls a model, because nothing in the app does. The
/// engine generates the pair and meters it; this side transports it.
final class RunTitleSummaryTests: XCTestCase {

    private let question = "What do vector database vendors claim about memory at 10M vectors?"

    private func created(_ at: Int = 1_000) -> RunEvent {
        RunEvent(
            seq: 1, at: at, kind: .created,
            detail: "run created",
            meta: RunEvent.RunMeta(
                title: "A provisional title",
                question: question,
                runnerLine: "claude-cli · fast",
                targetName: "This Mac",
                originDeviceId: "device-1",
                estimateLowCents: 0,
                estimateHighCents: 0
            )
        )
    }

    private func member(_ seq: Int, at: Int, state: RunEvent.Kind) -> RunEvent {
        RunEvent(seq: seq, at: at, kind: state, memberId: "m1", detail: "member")
    }

    // MARK: - A run that gets its pair

    func testACreatedRunStartsProvisionalAndQuotesThePerson() {
        let record = RunRecord.replay(id: "r1", events: [created()])
        XCTAssertEqual(record.label.provenance, .provisional)
        XCTAssertEqual(record.label.summary, RunLabelText.provisionalSummary)
        // Quoted, not generated: the title is the person's own first clause.
        XCTAssertTrue(question.hasPrefix(record.label.title.replacingOccurrences(of: "…", with: "")))
    }

    func testAGeneratedPairIsCarriedOntoTheRecord() {
        let events = [
            created(),
            RunEvent(
                seq: 2, at: 2_000, kind: .titleGenerated, detail: "titled",
                generated: RunEvent.GeneratedPair(
                    title: "Vector DB memory claims, vendor by vendor",
                    summary: "Five vendors publish figures; two are corroborated outside their own docs."
                )
            ),
        ]
        let record = RunRecord.replay(id: "r1", events: events)
        XCTAssertEqual(record.label.provenance, .generated)
        XCTAssertEqual(record.label.title, "Vector DB memory claims, vendor by vendor")
        XCTAssertEqual(record.title, record.label.title, "the rendered title must follow the label")
    }

    func testTheSwapIsLegibleAsTheSameRow() {
        // The row is keyed by run id and its amount does not move; what changes
        // is the words. A test that asserted only the new title would not catch
        // a swap that also lost the run's identity.
        let events = [
            created(),
            RunEvent(seq: 2, at: 2_000, kind: .spendCommitted, memberId: "m1", detail: "committed", cents: 410),
            RunEvent(
                seq: 3, at: 3_000, kind: .titleGenerated, detail: "titled",
                generated: RunEvent.GeneratedPair(title: "Vector DB memory claims", summary: "Two of five corroborated.")
            ),
        ]
        let before = RunRecord.replay(id: "r1", events: Array(events.prefix(2)))
        let after = RunRecord.replay(id: "r1", events: events)
        XCTAssertEqual(before.id, after.id)
        XCTAssertEqual(before.committedCents, after.committedCents)
        XCTAssertNotEqual(before.label.summary, after.label.summary)
    }

    func testAGeneratedLabelSurvivesASubsequentSettle() {
        let events = [
            created(),
            RunEvent(
                seq: 2, at: 2_000, kind: .titleGenerated, detail: "titled",
                generated: RunEvent.GeneratedPair(title: "A real title", summary: "A real summary.")
            ),
            RunEvent(seq: 3, at: 3_000, kind: .settled, detail: "complete"),
        ]
        let record = RunRecord.replay(id: "r1", events: events)
        XCTAssertEqual(record.label.provenance, .generated)
        XCTAssertEqual(record.label.title, "A real title")
    }

    // MARK: - A run that never gets one

    func testASettledRunWithNoReportSaysSoRatherThanPending() {
        // A run that failed before any member completed produced nothing. The
        // sentence says exactly that, and does NOT say the title could not be
        // generated — which would imply a report and an attempt that never were.
        let events = [
            created(),
            member(2, at: 2_000, state: .memberAdded),
            RunEvent(seq: 3, at: 3_000, kind: .memberFailed, memberId: "m1", detail: "died", failure: "permanent"),
            RunEvent(seq: 4, at: 4_000, kind: .settled, detail: "every member failed"),
        ]
        let record = RunRecord.replay(id: "r1", events: events)
        XCTAssertEqual(record.label.provenance, .unavailable)
        XCTAssertEqual(record.label.summary, RunLabelText.noReportSummary)
        XCTAssertNotEqual(record.label.summary, RunLabelText.provisionalSummary)
    }

    func testASettledRunThatRanButWasNeverTitledSaysThat() {
        let events = [
            created(),
            member(2, at: 2_000, state: .memberAdded),
            RunEvent(seq: 3, at: 3_000, kind: .memberDone, memberId: "m1", detail: "18 findings"),
            RunEvent(seq: 4, at: 4_000, kind: .settled, detail: "complete"),
        ]
        let record = RunRecord.replay(id: "r1", events: events)
        XCTAssertEqual(record.label.provenance, .unavailable)
        XCTAssertEqual(record.label.summary, RunLabelText.unavailableSummary)
    }

    func testACancelledRunIsStillLabelled() {
        let events = [
            created(),
            member(2, at: 2_000, state: .memberAdded),
            RunEvent(seq: 3, at: 3_000, kind: .cancelled, detail: "cancelled by the user"),
            RunEvent(seq: 4, at: 4_000, kind: .settled, detail: "cancelled after 4 minutes"),
        ]
        let record = RunRecord.replay(id: "r1", events: events)
        XCTAssertTrue(record.label.isWellFormed)
        XCTAssertEqual(record.label.provenance, .unavailable)
        // The settlement reason and the label are DIFFERENT facts and must not
        // have been conflated: one says how the run ended, the other what the
        // research found. A charge labelled with its own epitaph is the bug.
        XCTAssertEqual(record.summary, "cancelled after 4 minutes")
        XCTAssertNotEqual(record.label.summary, record.summary)
    }

    func testALiveRunKeepsSayingPending() {
        // `provisional` is simply true while a run is running. Pre-empting it
        // would state that generation failed before it was attempted.
        let events = [
            created(),
            member(2, at: 2_000, state: .memberAdded),
            RunEvent(seq: 3, at: 3_000, kind: .memberDispatched, memberId: "m1", detail: "running"),
        ]
        let record = RunRecord.replay(id: "r1", events: events)
        XCTAssertEqual(record.label.provenance, .provisional)
        XCTAssertEqual(record.label.summary, RunLabelText.provisionalSummary)
    }

    func testNoSummaryIsInventedForARunWithNoOutput() {
        let events = [
            created(),
            RunEvent(seq: 2, at: 2_000, kind: .settled, detail: "every member failed"),
        ]
        let record = RunRecord.replay(id: "r1", events: events)
        // The one surface whose whole claim is that it does not guess. The
        // summary is a stated fact about the absence, never a sentence
        // reconstructed from the question.
        XCTAssertFalse(record.label.summary.localizedCaseInsensitiveContains("vector"))
        XCTAssertFalse(record.label.summary.localizedCaseInsensitiveContains("memory"))
    }

    func testABlankGeneratedPairIsAStatedFailureNotAGeneratedLabel() {
        let events = [
            created(),
            RunEvent(
                seq: 2, at: 2_000, kind: .titleGenerated, detail: "title generation failed",
                generated: RunEvent.GeneratedPair(title: "", summary: "")
            ),
        ]
        let record = RunRecord.replay(id: "r1", events: events)
        XCTAssertEqual(record.label.provenance, .unavailable)
        XCTAssertEqual(record.label.summary, RunLabelText.unavailableSummary)
    }

    func testEveryTerminalPathLeavesAWellFormedLabel() {
        // The ledger's rule: a charge cannot be unlabelled. That is a claim
        // about every path, so every path is driven.
        let endings: [[RunEvent]] = [
            [RunEvent(seq: 9, at: 9_000, kind: .settled, detail: "complete")],
            [RunEvent(seq: 9, at: 9_000, kind: .settled, detail: "")],
            [RunEvent(seq: 9, at: 9_000, kind: .cancelled, detail: "stopped"),
             RunEvent(seq: 10, at: 9_500, kind: .settled, detail: "cancelled")],
            [RunEvent(seq: 9, at: 9_000, kind: .memberFailed, memberId: "m1", detail: "x", failure: "permanent"),
             RunEvent(seq: 10, at: 9_500, kind: .settled, detail: "failed")],
        ]
        for ending in endings {
            let record = RunRecord.replay(id: "r1", events: [created()] + ending)
            XCTAssertTrue(record.label.isWellFormed, "a terminal path left a bare row")
            XCTAssertNotEqual(record.label.provenance, .provisional, "a settled run still promises a summary")
        }
    }

    // MARK: - The journal round trip

    func testAGeneratedPairSurvivesTheJournalRoundTrip() throws {
        // A stored property a hand-written decoder does not read is silently
        // always nil: the event parses, the run replays, and the payload is
        // simply gone. That failure is invisible to any test that builds the
        // event in memory, so this one goes through JSON.
        let event = RunEvent(
            seq: 2, at: 2_000, kind: .titleGenerated, detail: "titled",
            generated: RunEvent.GeneratedPair(title: "A title", summary: "A summary.")
        )
        let data = try JSONEncoder().encode(event)
        let decoded = try JSONDecoder().decode(RunEvent.self, from: data)
        XCTAssertEqual(decoded.kind, .titleGenerated)
        XCTAssertEqual(decoded.generated?.title, "A title")
        XCTAssertEqual(decoded.generated?.summary, "A summary.")
    }

    func testAJournalWrittenBeforeThisFieldExistedStillReplays() throws {
        // Older journals carry no `generated` key at all. A run whose history
        // cannot be read is a run that has to be abandoned.
        let json = #"{"seq":1,"at":1000,"kind":"settled","detail":"complete"}"#
        let decoded = try JSONDecoder().decode(RunEvent.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.kind, .settled)
        XCTAssertNil(decoded.generated)
    }

    func testAnUnknownKindStillReplays() throws {
        let json = #"{"seq":1,"at":1000,"kind":"somethingNewer","detail":"x"}"#
        let decoded = try JSONDecoder().decode(RunEvent.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.kind, .memberProgress)
    }
}
