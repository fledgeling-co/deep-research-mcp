import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// A refusal is not a run, and this is the suite that makes that a fact about
/// the data rather than a claim in a design document.
///
/// Before this, a budget refusal was journalled and projected as `state ==
/// .failed` with the refusal sentence in `lines` — so `RunStoppedView` drew it
/// with the **dark terminal block**, which DESIGN.md reserves for a run that is
/// actually executing. Nothing carried the provider or the reset date either, so
/// the mock's `#blocked` card could not have been built from it.
final class RunRefusalProjectionTests: XCTestCase {

    private let now = 1_754_000_000_000

    private func member(id: String, everDispatched: Bool) -> RunRecord.Member {
        RunRecord.Member(
            id: id, label: id, state: .failed,
            failure: .permanent, everDispatched: everDispatched,
            detail: "refused"
        )
    }

    private func record(
        everDispatched: Bool,
        refusal: RunRefusal?
    ) -> RunRecord {
        RunRecord(
            id: "run_1",
            title: "Vector DB memory claims",
            startedAt: now,
            finishedAt: now,
            members: [member(id: "vercelAISDK", everDispatched: everDispatched)],
            lines: [StatusSnapshot.RunLine(
                id: "l1", at: "14:09:02", member: "vercelAISDK", tone: .bad,
                text: "Estimated $3–7; $0.00 of $25.00 remains this period."
            )],
            refusal: refusal
        )
    }

    private var aRefusal: RunRefusal {
        RunRefusal(
            headline: "This run would exceed the OpenAI budget",
            detail: "Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.",
            providerId: "openai",
            providerLabel: "OpenAI",
            resetLabel: "1 Sep"
        )
    }

    // MARK: - A4

    func testARunThatNeverDispatchedCarriesItsRefusal() {
        let run = RunProjection.run(record(everDispatched: false, refusal: aRefusal), now: now)

        XCTAssertFalse(run.everRan)
        XCTAssertEqual(run.refusal?.providerId, "openai")
        XCTAssertEqual(run.refusal?.resetLabel, "1 Sep")
    }

    /// The discrimination, the other way. A run that got a child and was later
    /// refused a retry has real output behind it and a real charge on the ledger;
    /// drawing the refusal card over it would claim nothing was charged.
    func testARunThatDidDispatchCarriesNoRefusalHoweverItEnded() {
        let run = RunProjection.run(record(everDispatched: true, refusal: aRefusal), now: now)

        XCTAssertTrue(run.everRan)
        XCTAssertNil(run.refusal)
    }

    /// A pre-dispatch refusal that is not about money — an absent binary, an
    /// ambiguous one — still never ran, so it still gets no terminal block. It
    /// carries no `#blocked` card, because that card is about a budget and the
    /// mock draws `#norunner` for this one.
    func testARunnerRefusalNeverRanAndStillCarriesNoBudgetCard() {
        let run = RunProjection.run(record(everDispatched: false, refusal: nil), now: now)

        XCTAssertFalse(run.everRan)
        XCTAssertNil(run.refusal)
    }

    /// A run with no members has not run. `allSatisfy` over an empty list is
    /// `true`, which is the one-character version of this bug.
    func testARunWithNoMembersHasNotRun() {
        XCTAssertFalse(RunProjection.everRan(RunRecord(id: "run_0")))
    }

    // MARK: - The journal

    /// Replay is the only constructor, so the refusal has to survive a round trip
    /// through events or it is a field the record can never actually hold.
    func testTheRefusalSurvivesReplay() throws {
        let events = [
            RunEvent(seq: 1, at: now, kind: .created, detail: "run created — 1 member"),
            RunEvent(seq: 2, at: now, kind: .memberAdded, memberId: "vercelAISDK", detail: "queued"),
            RunEvent(
                seq: 3, at: now, kind: .memberFailed, memberId: "vercelAISDK",
                detail: "refused", failure: FailureClass.permanent.rawValue,
                refusal: aRefusal
            ),
        ]
        let replayed = RunRecord.replay(id: "run_1", events: events, offsetSeconds: 0)

        XCTAssertEqual(replayed.refusal, aRefusal)
    }

    /// A journal written before this field existed. Every hop is Optional for
    /// exactly this case, and `DOS-ios-shell` already paid for what happens when
    /// one is not.
    func testAJournalWithNoRefusalFieldReplaysUnchanged() throws {
        let json = """
        {"seq":3,"at":\(now),"kind":"memberFailed","memberId":"vercelAISDK",\
        "detail":"refused","failure":"permanent"}
        """
        let event = try JSONDecoder().decode(RunEvent.self, from: Data(json.utf8))

        XCTAssertNil(event.refusal)
        XCTAssertEqual(event.kind, .memberFailed)
    }

    /// A status file written before `everRan` existed decodes to `true`, not
    /// `false`. The other default would silently delete the terminal output of
    /// every historical run on the machine.
    func testAStatusFileWithoutEverRanKeepsItsTerminalBlock() throws {
        let json = """
        {"id":"run_1","title":"t","runner":"r","startedAt":\(now),"state":"failed"}
        """
        let run = try JSONDecoder().decode(StatusSnapshot.Run.self, from: Data(json.utf8))

        XCTAssertTrue(run.everRan)
        XCTAssertNil(run.refusal)
    }

    /// The headline has one producer, and this is the assertion that keeps it
    /// that way: the sentence the Mac's card heads with is the sentence
    /// `BudgetGuard.decide` puts on the wire.
    func testTheHeadlineIsBudgetGuardsOwnSentence() throws {
        let decision = BudgetGuard.decide(
            standings: [ProviderStanding(
                provider: .openai,
                budget: BudgetLimit(provider: .openai, limitCents: 2500),
                settledCents: 2500,
                periodResetLabel: "1 Sep"
            )],
            estimateLowUsd: 3, estimateHighUsd: 7,
            requested: [.openai]
        )

        guard case let .refused(refusals, message) = decision else {
            return XCTFail("a $7 run must not fit in a spent $25 ceiling")
        }
        XCTAssertEqual(BudgetGuard.headline(for: refusals), message)
        XCTAssertEqual(message, "This run would exceed the OpenAI budget")
    }
}
