import XCTest
@testable import AppCore

/// AC3 and AC8 — the popover renders from a snapshot alone, with no window and no
/// SwiftUI in the process.
final class PopoverModelTests: XCTestCase {

    private let now = Date(timeIntervalSince1970: 1_754_659_320) // 8 Aug 2026, 14:22 UTC

    // MARK: - The live variant, against the mock

    func testTheLivePanelCarriesEveryLineTheMockDraws() {
        let model = PopoverModel.make(from: .init(snapshot: liveFixture(), outcome: .loaded), now: now)

        XCTAssertEqual(model.machineLabel, "This machine · Studio Mac")
        XCTAssertTrue(model.keyed)
        XCTAssertEqual(model.keyedChipTitle, "Keyed")

        guard case let .live(runs) = model.mode else { return XCTFail("expected the live variant") }
        XCTAssertEqual(runs.count, 2, "the mock's `Running · 2`")
        XCTAssertEqual(runs[0].title, "Australian AI procurement rules for SMEs")
        XCTAssertEqual(runs[0].detail, "gemini · max · 12m 04s elapsed")
        XCTAssertEqual(runs[0].cost, "~$3–7")
        XCTAssertEqual(runs[1].detail, "free panel · 4 CLIs · 3m 41s elapsed")
        XCTAssertEqual(runs[1].cost, "$0", "a free panel costs nothing and says so")

        XCTAssertEqual(model.budgets.count, 2)
        XCTAssertEqual(model.budgets[0].provider, "GEMINI")
        XCTAssertEqual(model.budgets[0].amounts, "$41.20 / $60 · Aug")
        XCTAssertEqual(model.budgets[0].presentation.tone, .normal)
        XCTAssertEqual(model.budgets[1].provider, "PERPLEXITY")
        XCTAssertEqual(model.budgets[1].amounts, "$17.40 / $20 · Aug")
        XCTAssertEqual(model.budgets[1].presentation.tone, .warning)

        XCTAssertEqual(model.fleetSummary, "3 devices · 2 reachable")
        XCTAssertNotNil(model.syncedAt)
        XCTAssertNil(model.staleNotice)
        XCTAssertNil(model.degradedNotice)
        XCTAssertNil(model.offlineNotice)
    }

    func testTheLivePanelNeedsNoWindowAndNoNetwork() {
        // The whole model is a pure function of (snapshot, now). If that stops being
        // true, this test stops compiling — which is the point of asserting it.
        let a = PopoverModel.make(from: .init(snapshot: liveFixture(), outcome: .loaded), now: now)
        let b = PopoverModel.make(from: .init(snapshot: liveFixture(), outcome: .loaded), now: now)
        XCTAssertEqual(a, b, "the same snapshot at the same instant must render identically")
    }

    func testARetryingRunIsMarkedAsSuchWithoutBecomingAFailure() {
        var snapshot = liveFixture()
        snapshot.runs[0].state = .retrying
        let model = PopoverModel.make(from: .init(snapshot: snapshot, outcome: .loaded), now: now)
        guard case let .live(runs) = model.mode else { return XCTFail("expected the live variant") }
        XCTAssertTrue(runs[0].isRetrying)
        XCTAssertEqual(runs.count, 2, "a retrying run is still a live run")
    }

    // MARK: - The idle variant, against the mock

    func testTheIdlePanelShowsTheLastFinishedRunAndTheMonthsSpend() {
        let model = PopoverModel.make(from: .init(snapshot: idleFixture(), outcome: .loaded), now: now)

        guard case let .idle(lastFinished, spend) = model.mode else {
            return XCTFail("expected the idle variant")
        }
        XCTAssertEqual(lastFinished, "Last finished 41 minutes ago — “Vector DB memory claims”.")
        XCTAssertEqual(spend?.spent, "$58.60")
        XCTAssertEqual(spend?.context, "of $110 across 4 keys")
        XCTAssertEqual(spend?.presentation.tone, .normal)

        XCTAssertNil(model.fleetSummary, "the mock draws the fleet footer on the live panel only")
    }

    func testAFirstRunPanelSaysNothingHasRunRatherThanShowingAnEmptyList() {
        let model = PopoverModel.make(from: .init(snapshot: .empty, outcome: .absent), now: now)
        guard case let .idle(lastFinished, spend) = model.mode else {
            return XCTFail("expected the idle variant")
        }
        XCTAssertNil(lastFinished, "nothing has finished, so there is no line to draw")
        XCTAssertNil(spend)
        XCTAssertEqual(model.keyedChipTitle, "Not keyed")
        XCTAssertEqual(model.machineLabel, "This machine · This Mac")
        XCTAssertNil(model.degradedNotice, "an absent file on a fresh install is not a degradation")
    }

    func testOnlyASettledRunCountsAsLastFinished() {
        var snapshot = idleFixture()
        snapshot.runs.append(
            .init(id: "cancelled", title: "Reddit sentiment", runner: "gemini · fast",
                  startedAt: 0, finishedAt: 1_754_659_310_000, state: .cancelled)
        )
        let model = PopoverModel.make(from: .init(snapshot: snapshot, outcome: .loaded), now: now)
        guard case let .idle(lastFinished, _) = model.mode else { return XCTFail("expected idle") }
        XCTAssertEqual(lastFinished, "Last finished 41 minutes ago — “Vector DB memory claims”.",
                       "a cancelled run is not a finished one, even though it is more recent")
    }

    // MARK: - Stale is stated (AC8, R8)

    func testASnapshotOlderThanItsWindowSaysSo() {
        var snapshot = liveFixture()
        snapshot.updatedAt = Int(now.addingTimeInterval(-95).timeIntervalSince1970 * 1000)
        let model = PopoverModel.make(from: .init(snapshot: snapshot, outcome: .loaded), now: now)
        XCTAssertEqual(model.staleNotice, "Last updated 1m 35s ago — this may be out of date.")
        XCTAssertNil(model.syncedAt, "a stale snapshot does not claim a sync time")
    }

    func testAFreshSnapshotCarriesNoStaleNotice() {
        var snapshot = liveFixture()
        snapshot.updatedAt = Int(now.addingTimeInterval(-5).timeIntervalSince1970 * 1000)
        XCTAssertNil(PopoverModel.make(from: .init(snapshot: snapshot, outcome: .loaded), now: now).staleNotice)
    }

    // MARK: - Degraded reads say which nothing they are showing (R7)

    func testAMalformedStatusFileIsDistinguishedFromNothingHavingHappened() {
        let model = PopoverModel.make(
            from: .init(snapshot: .empty, outcome: .malformed("dataCorrupted")), now: now
        )
        XCTAssertNotNil(model.degradedNotice)
        XCTAssertTrue(model.degradedNotice!.contains("rather than something wrong"))
    }

    func testAFutureVersionTellsTheUserToUpdateRatherThanReportingCorruption() {
        let model = PopoverModel.make(
            from: .init(snapshot: .empty, outcome: .unsupportedVersion(4)), now: now
        )
        XCTAssertEqual(
            model.degradedNotice,
            "The status file is version 4; this app understands 1. Update Dossier."
        )
    }

    func testOfflineIsPausedRatherThanFailed() {
        var snapshot = liveFixture()
        snapshot.online = false
        let model = PopoverModel.make(from: .init(snapshot: snapshot, outcome: .loaded), now: now)
        XCTAssertEqual(
            model.offlineNotice,
            "Paused — offline. Runs resume on their own when the connection returns."
        )
    }

    // MARK: - Formatting

    func testWholeAmountsDropTheCentsExactlyAsTheMockWritesThem() {
        XCTAssertEqual(PopoverModel.money(60), "$60")
        XCTAssertEqual(PopoverModel.money(41.20), "$41.20")
        XCTAssertEqual(PopoverModel.money(0), "$0")
    }

    func testASingleKeyIsNotPluralised() {
        var snapshot = idleFixture()
        snapshot.spendThisMonth = .init(spent: 4, limit: 20, keyCount: 1)
        let model = PopoverModel.make(from: .init(snapshot: snapshot, outcome: .loaded), now: now)
        guard case let .idle(_, spend) = model.mode else { return XCTFail("expected idle") }
        XCTAssertEqual(spend?.context, "of $20 across 1 key")
    }

    // MARK: - Fixtures, taken from the mock

    private func liveFixture() -> StatusSnapshot {
        StatusSnapshot(
            updatedAt: Int(now.timeIntervalSince1970 * 1000),
            online: true,
            machine: .init(id: "studio", name: "Studio Mac", keyed: true),
            runs: [
                .init(
                    id: "r1", title: "Australian AI procurement rules for SMEs",
                    runner: "gemini · max",
                    startedAt: Int(now.addingTimeInterval(-724).timeIntervalSince1970 * 1000),
                    state: .running, costLow: 3, costHigh: 7
                ),
                .init(
                    id: "r2", title: "Vector DB memory claims, vendor by vendor",
                    runner: "free panel · 4 CLIs",
                    startedAt: Int(now.addingTimeInterval(-221).timeIntervalSince1970 * 1000),
                    state: .running
                ),
            ],
            budgets: [
                .init(id: "gemini", provider: "Gemini", spent: 41.20, limit: 60, period: "Aug"),
                .init(id: "pplx", provider: "Perplexity", spent: 17.40, limit: 20, period: "Aug"),
            ],
            fleet: .init(devices: [
                .init(id: "a", name: "Studio Mac", reachability: .reachable, detail: "4 keys"),
                .init(id: "b", name: "Loft MacBook Pro", reachability: .reachable, detail: "4 keys"),
                .init(id: "c", name: "Mac mini (office)", reachability: .unreachable, detail: "last seen 3 days ago"),
            ])
        )
    }

    private func idleFixture() -> StatusSnapshot {
        StatusSnapshot(
            updatedAt: Int(now.timeIntervalSince1970 * 1000),
            machine: .init(id: "studio", name: "Studio Mac", keyed: true),
            runs: [
                .init(
                    id: "done", title: "Vector DB memory claims", runner: "free panel · 4 CLIs",
                    startedAt: 0,
                    finishedAt: Int(now.addingTimeInterval(-41 * 60).timeIntervalSince1970 * 1000),
                    state: .done
                ),
            ],
            spendThisMonth: .init(spent: 58.60, limit: 110, keyCount: 4)
        )
    }
}
