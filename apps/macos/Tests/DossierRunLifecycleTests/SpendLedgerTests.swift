import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The debit. `BudgetGuard` shipped with no producer for its standings, so this
/// is the half that makes a budget capable of refusing anything.
final class SpendLedgerTests: XCTestCase {

    private let august = Date(timeIntervalSince1970: 1_754_000_000)  // 2025-08-01ish
    private let utc = TimeZone(identifier: "UTC")!

    // MARK: - Harness

    /// A record shaped the way the engine's replay would leave one, without
    /// running the engine: this suite is about the projection, and the events
    /// that produce these fields are asserted in `SpendCommitTests`.
    private func record(
        id: String,
        memberId: String,
        committedCents: Cents,
        committedAt: Date?,
        finished: Bool
    ) -> RunRecord {
        RunRecord(
            id: id,
            startedAt: Int(august.timeIntervalSince1970 * 1000),
            finishedAt: finished ? Int(august.timeIntervalSince1970 * 1000) : nil,
            members: [RunRecord.Member(
                id: memberId,
                label: memberId,
                state: finished ? .done : .running,
                spendCommitted: committedCents > 0,
                committedCents: committedCents,
                committedAt: committedAt.map { Int($0.timeIntervalSince1970 * 1000) },
                everDispatched: true
            )]
        )
    }

    private func vercelLimit(_ cents: Cents) -> BudgetLimit {
        BudgetLimit(provider: .vercel, limitCents: cents)
    }

    private func standing(_ standings: [ProviderStanding], _ provider: ProviderId)
        throws -> ProviderStanding {
        try XCTUnwrap(standings.first { $0.provider == provider })
    }

    // MARK: - Committed and settled are two figures

    /// The web mock draws the in-flight row as a **Committed** chip and the
    /// finished ones as settled figures. They are not one number.
    func testALiveRunIsCommittedAndAFinishedRunIsSettled() throws {
        let standings = SpendLedger.standings(
            records: [
                record(id: "a", memberId: "vercelAISDK", committedCents: 300,
                       committedAt: august, finished: false),
                record(id: "b", memberId: "vercelAISDK", committedCents: 700,
                       committedAt: august, finished: true),
            ],
            limits: [vercelLimit(2500)],
            now: august, timeZone: utc
        )

        let vercel = try standing(standings, .vercel)
        XCTAssertEqual(vercel.committedCents, 300)
        XCTAssertEqual(vercel.settledCents, 700)
    }

    /// A9 / `DOS-keys-budgets` A6, which had no producer until now.
    ///
    /// "Two runs started forty seconds apart must not both fit in the same last
    /// $5." The first run's reservation is committed-but-unsettled, and the guard
    /// counts it — which is only true if something puts it in the standings.
    func testAnUnsettledReservationAlreadyCountsAgainstTheRemainder() throws {
        let live = record(id: "a", memberId: "vercelAISDK", committedCents: 2000,
                          committedAt: august, finished: false)

        let decision = BudgetGuard.decide(
            standings: SpendLedger.standings(
                records: [live], limits: [vercelLimit(2500)], now: august, timeZone: utc
            ),
            estimateLowUsd: 3, estimateHighUsd: 7,
            requested: [.vercel]
        )

        guard case let .refused(refusals, _) = decision else {
            return XCTFail("a $7 run must not fit in the $5 a live run left")
        }
        XCTAssertEqual(refusals.first?.remainingCents, 500)
    }

    /// And the same budget with that run absent allows it, so the refusal above
    /// is the reservation's doing rather than the ceiling's.
    func testTheSameCeilingAllowsTheRunWhenNothingIsReserved() {
        let decision = BudgetGuard.decide(
            standings: SpendLedger.standings(
                records: [], limits: [vercelLimit(2500)], now: august, timeZone: utc
            ),
            estimateLowUsd: 3, estimateHighUsd: 7,
            requested: [.vercel]
        )
        guard case .allowed = decision else {
            return XCTFail("an empty ledger refuses nothing")
        }
    }

    // MARK: - What does not count

    /// A released reservation is neither committed nor settled. `RunRecord`
    /// subtracts it, so a member that never ran contributes nothing — which is
    /// what stops a crashed dispatch holding a budget hostage for a month.
    func testAReleasedReservationCountsForNothing() throws {
        let standings = SpendLedger.standings(
            records: [record(id: "a", memberId: "vercelAISDK", committedCents: 0,
                             committedAt: nil, finished: true)],
            limits: [vercelLimit(2500)],
            now: august, timeZone: utc
        )
        let vercel = try standing(standings, .vercel)
        XCTAssertEqual(vercel.committedCents, 0)
        XCTAssertEqual(vercel.settledCents, 0)
    }

    /// A CLI's spend belongs to no provider budget, so it moves no meter. It is
    /// still committed on the run — the ledger simply has no key to attribute it
    /// to, and inventing one would put a subscription's cost on somebody's
    /// metered ceiling.
    func testASubscriptionRunnersSpendMovesNoProviderBudget() {
        let standings = SpendLedger.standings(
            records: [record(id: "a", memberId: "claudeOpus", committedCents: 300,
                             committedAt: august, finished: false)],
            limits: [vercelLimit(2500)],
            now: august, timeZone: utc
        )
        XCTAssertEqual(standings.first { $0.provider == .vercel }?.committedCents, 0)
    }

    /// The period is half-open, and a commitment belongs to the window the money
    /// moved in — not the one the run started in.
    func testACommitmentOutsideTheWindowIsNotCounted() throws {
        let lastMonth = Calendar(identifier: .gregorian).date(byAdding: .month, value: -1, to: august)!
        let standings = SpendLedger.standings(
            records: [record(id: "a", memberId: "vercelAISDK", committedCents: 700,
                             committedAt: lastMonth, finished: true)],
            limits: [vercelLimit(2500)],
            now: august, timeZone: utc
        )
        XCTAssertEqual(try standing(standings, .vercel).settledCents, 0)
    }

    // MARK: - The rows the status file carries

    /// The meter draws committed **plus** settled: a reservation taken ninety
    /// seconds ago is money the budget no longer has, and a card showing only
    /// settled spend would invite a second run into a remainder that covers one.
    func testTheBudgetRowSpentIsCommittedPlusSettled() throws {
        let rows = SpendLedger.budgets(
            records: [
                record(id: "a", memberId: "vercelAISDK", committedCents: 300,
                       committedAt: august, finished: false),
                record(id: "b", memberId: "vercelAISDK", committedCents: 700,
                       committedAt: august, finished: true),
            ],
            limits: [vercelLimit(2500)],
            now: august, timeZone: utc
        )

        let row = try XCTUnwrap(rows.first)
        XCTAssertEqual(row.spent, 10)
        XCTAssertEqual(row.limit, 25)
        // Named as the budget vocabulary names it, which is what the composer
        // now matches on.
        XCTAssertEqual(row.provider, Providers.descriptor(.vercel).label)
    }

    /// A provider with no ceiling gets no row: an absent budget is the "not set"
    /// card `KeysBudgetsModel` already draws, not a zero-limit meter.
    func testAProviderWithNoCeilingGetsNoRow() {
        let rows = SpendLedger.budgets(
            records: [record(id: "a", memberId: "vercelAISDK", committedCents: 300,
                             committedAt: august, finished: false)],
            limits: [],
            now: august, timeZone: utc
        )
        XCTAssertTrue(rows.isEmpty)
    }

    /// …but it still appears in the standings, because spend against no ceiling
    /// is money that happened and dropping the row would hide it.
    func testSpendWithNoCeilingStillAppearsInTheStandings() throws {
        let standings = SpendLedger.standings(
            records: [record(id: "a", memberId: "vercelAISDK", committedCents: 300,
                             committedAt: august, finished: false)],
            limits: [],
            now: august, timeZone: utc
        )
        let vercel = try standing(standings, .vercel)
        XCTAssertEqual(vercel.committedCents, 300)
        XCTAssertNil(vercel.budget, "an absent ceiling is absent, not zero")
    }

    // MARK: - The authority over those standings

    func testTheAuthorityRefusesWhenTheLedgerSaysTheCeilingIsSpent() throws {
        let spent = record(id: "a", memberId: "vercelAISDK", committedCents: 2500,
                           committedAt: august, finished: true)
        let authority = BudgetSpendAuthority(standings: { [self] in
            SpendLedger.standings(
                records: [spent], limits: [vercelLimit(2500)], now: august, timeZone: utc
            )
        })

        let decision = authority.authorise(SpendRequest(
            runId: "r", memberId: "vercelAISDK", runner: .vercelAISDK, tier: .max
        ))

        guard case let .refused(refusal) = decision else {
            return XCTFail("a spent ceiling refuses")
        }
        XCTAssertEqual(refusal.remainingCents, 0)
        XCTAssertTrue(refusal.message.contains("Nothing has been charged"), refusal.message)
    }

    /// A runner that draws on no provider key cannot be refused by a per-key
    /// ceiling — there is no key to have one — but it still commits its band.
    func testASubscriptionRunnerIsAllowedEvenWithEveryCeilingSpent() throws {
        let spent = record(id: "a", memberId: "vercelAISDK", committedCents: 2500,
                           committedAt: august, finished: true)
        let authority = BudgetSpendAuthority(standings: { [self] in
            SpendLedger.standings(
                records: [spent], limits: [vercelLimit(2500)], now: august, timeZone: utc
            )
        })

        let decision = authority.authorise(SpendRequest(
            runId: "r", memberId: "claudeOpus", runner: .claudeOpus, tier: .fast
        ))
        XCTAssertEqual(decision, .allowed(cents: 0))
    }

    /// The band is the composer's own function, not a second arithmetic path.
    func testTheAllowedFigureIsTheComposersBand() {
        let authority = BudgetSpendAuthority(standings: { [] })
        let decision = authority.authorise(SpendRequest(
            runId: "r", memberId: "codex", runner: .codex, tier: .max
        ))
        let card = ResearchEstimate.cents(
            tier: .max, billing: RunnerCatalogue.descriptor(for: .codex).billing
        )
        XCTAssertEqual(decision, .allowed(cents: card.high))
    }

    /// With no budget configured at all, nothing is refused and the figure is
    /// still recorded — the state this Mac is actually in today.
    func testTheUnbudgetedAuthorityRecordsWithoutRefusing() {
        let decision = UnbudgetedSpendAuthority().authorise(SpendRequest(
            runId: "r", memberId: "codex", runner: .codex, tier: .fast
        ))
        guard case let .allowed(cents) = decision else { return XCTFail("nothing to refuse with") }
        XCTAssertGreaterThan(cents, 0)
    }
}
