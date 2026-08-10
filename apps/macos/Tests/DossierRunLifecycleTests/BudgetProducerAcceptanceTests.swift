import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The chain, end to end, through the objects the app actually builds.
///
/// The brief's sharpest finding was that `RunHost.budgetLimits` defaulted to
/// `{ [] }` and nothing produced one, so no run could ever be refused for money.
/// This suite walks the whole path that finding names: an intent file arrives, a
/// ceiling lands on disk, the host publishes a budget row against it, and the
/// real `BudgetSpendAuthority` — reading the real host's standings through the
/// real store — refuses a spend the ceiling cannot cover.
final class BudgetProducerAcceptanceTests: XCTestCase {

    private var root: URL!
    private var paths: ShellPaths!
    private var now: Date!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-producer-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        now = Date(timeIntervalSince1970: 1_754_000_000)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func makeHost(store: BudgetLimitStore) -> RunHost {
        RunHost.budgeted(
            engine: RunEngine(
                journal: RunJournal(paths: RunStorePaths(shell: paths)),
                writer: StatusWriter(paths: paths, now: { self.now }),
                inbox: IntentInbox(paths: paths),
                clock: { self.now },
                jitter: { _ in 0 },
                zoneOffset: 0
            ),
            store: store,
            inbox: IntentInbox(paths: paths),
            clock: { self.now },
            machine: { .unknown },
            timeZone: TimeZone(identifier: "UTC")!,
            // No reporter: this Mac is not paired, and a suite that reached the
            // network would be asserting somebody else's uptime.
            progress: nil
        )
    }

    private func writeSetBudget(_ payload: [String: String]) throws {
        try IntentWriter(paths: paths, now: { self.now }).record(.setBudget, payload: payload)
    }

    private func published() throws -> StatusSnapshot {
        let data = try Data(contentsOf: paths.statusFile)
        return try JSONDecoder().decode(StatusSnapshot.self, from: data)
    }

    // MARK: - A1

    /// The whole producer, in one turn: the person typed a ceiling, the shell
    /// wrote an intent, and the next tick published a budget the card can draw.
    func testAnIntentBecomesACeilingThePublishedStatusCarries() throws {
        let store = BudgetLimitStore(paths: paths)
        let host = makeHost(store: store)

        try writeSetBudget([
            IntentPayload.provider: "vercel",
            IntentPayload.limitCents: "2500",
        ])

        let report = host.tick(now: now)
        XCTAssertEqual(report.consumed, 1)
        XCTAssertEqual(
            report.outcomes,
            [.budgetSet(provider: "vercel", limitCents: 2500)]
        )

        let row = try XCTUnwrap(try published().budgets.first)
        XCTAssertEqual(row.id, "vercel")
        XCTAssertEqual(row.limit, Decimal(25))
        XCTAssertEqual(row.spent, 0)
    }

    /// A3 — the before picture, asserted rather than remembered. With no ceiling
    /// the identical tick publishes no budget at all, which is the state the Mac
    /// shipped in: a ledger that was truthful and refused nothing.
    func testWithNoCeilingThereIsNoBudgetRowAndNothingToRefuseAgainst() throws {
        let store = BudgetLimitStore(paths: paths)
        let host = makeHost(store: store)

        _ = host.tick(now: now)

        XCTAssertTrue(try published().budgets.isEmpty)
        XCTAssertTrue(host.standings().isEmpty)
    }

    // MARK: - A2

    /// The knot `HostAssembly` unties, proved with the real types.
    ///
    /// `BudgetSpendAuthority` is constructed **before** the host whose standings
    /// it reads, so the box is the only thing that makes the ceiling reachable
    /// from the money decision. This asserts the ceiling written by an intent
    /// arrives at the authority, and that the authority refuses against it.
    func testTheCeilingReachesTheAuthorityAndRefusesASpendItCannotCover() throws {
        let store = BudgetLimitStore(paths: paths)
        let host = makeHost(store: store)

        try writeSetBudget([
            IntentPayload.provider: "vercel",
            IntentPayload.limitCents: "100",  // $1.00 — a fast run's high end is $3
        ])
        _ = host.tick(now: now)

        let box = StandingsBox()
        box.bind(host)
        let authority = BudgetSpendAuthority(standings: { box.read() })

        let decision = authority.authorise(SpendRequest(
            runId: "run_x", memberId: "vercelAISDK", runner: .vercelAISDK, tier: .fast
        ))

        guard case let .refused(refusal) = decision else {
            return XCTFail("a $3 high end must not fit under a $1 ceiling")
        }
        XCTAssertEqual(refusal.provider, .vercel)
        XCTAssertEqual(refusal.limitCents, 100)
        XCTAssertTrue(refusal.message.contains("Nothing has been charged."))
    }

    /// The same request, one ceiling higher, is allowed — so the refusal above is
    /// the ceiling doing its job rather than the path being broken.
    func testTheSameSpendIsAllowedUnderACeilingThatCoversIt() throws {
        let store = BudgetLimitStore(paths: paths)
        let host = makeHost(store: store)

        try writeSetBudget([
            IntentPayload.provider: "vercel",
            IntentPayload.limitCents: "5000",
        ])
        _ = host.tick(now: now)

        let box = StandingsBox()
        box.bind(host)
        let decision = BudgetSpendAuthority(standings: { box.read() }).authorise(SpendRequest(
            runId: "run_x", memberId: "vercelAISDK", runner: .vercelAISDK, tier: .fast
        ))

        guard case let .allowed(cents) = decision else {
            return XCTFail("a $3 high end fits under a $50 ceiling")
        }
        XCTAssertEqual(cents, 300)
    }

    /// Clearing the ceiling puts the Mac back where it was, and the run that was
    /// refused a moment ago is allowed again. "No budget" is not "a budget of
    /// zero", and this is the assertion that says so through the whole chain.
    func testClearingTheCeilingStopsRefusing() throws {
        let store = BudgetLimitStore(paths: paths)
        let host = makeHost(store: store)

        try writeSetBudget([IntentPayload.provider: "vercel", IntentPayload.limitCents: "100"])
        _ = host.tick(now: now)
        try writeSetBudget([IntentPayload.provider: "vercel", IntentPayload.limitCents: "0"])
        let report = host.tick(now: now)

        XCTAssertEqual(report.outcomes, [.budgetCleared(provider: "vercel")])
        XCTAssertTrue(try published().budgets.isEmpty)

        let box = StandingsBox()
        box.bind(host)
        guard case .allowed = BudgetSpendAuthority(standings: { box.read() }).authorise(
            SpendRequest(runId: "r", memberId: "vercelAISDK", runner: .vercelAISDK, tier: .fast)
        ) else {
            return XCTFail("with no ceiling nothing may be refused")
        }
    }

    // MARK: - A7

    /// A payload that cannot become a ceiling is refused with a sentence, and the
    /// sentence reaches `TickReport.refusals` — which is what the attention row
    /// renders. Before this it reached nothing at all.
    func testARefusedBudgetReachesTheTicksRefusals() throws {
        let host = makeHost(store: BudgetLimitStore(paths: paths))

        try writeSetBudget([
            IntentPayload.provider: "vercel",
            IntentPayload.limitCents: "twenty-five",
        ])

        let report = host.tick(now: now)
        XCTAssertEqual(report.refusals.count, 1)
        XCTAssertTrue(try XCTUnwrap(report.refusals.first).contains("Nothing was changed"))
    }

    // MARK: - The blocker this feature does NOT remove, asserted so it cannot be forgotten

    /// **The second reason a run cannot be refused for money on this Mac.**
    ///
    /// `RunnerFunding` names exactly one provider-funded runner — the Vercel AI
    /// SDK — and `RunnerCatalogue` gives it `kind: .hostedSDK`. So
    /// `StartRequestFactory` refuses it before a run is created (*"has no command
    /// line"*), and `RunDispatcher` refuses it again at dispatch. Every runner
    /// this Mac can actually spawn is a subscription or an unconfirmed CLI, and
    /// `RunnerFunding.provider` returns nil for all of them — so `BudgetGuard` is
    /// asked about nothing and allows.
    ///
    /// The ceiling this feature produces is therefore real, reaches the
    /// authority, and refuses correctly when asked; it is not yet asked by a run,
    /// for a reason that lives in the runner catalogue rather than here. Asserted
    /// so that the day a metered subprocess runner lands, this test fails and
    /// somebody reads the sentence above.
    func testEverySpawnableRunnerIsUnfundedSoNoRunReachesTheCeilingYet() {
        for runner in RunnerID.allCases {
            let descriptor = RunnerCatalogue.descriptor(for: runner)
            guard RunnerFunding.provider(for: runner) != nil else { continue }
            XCTAssertEqual(
                descriptor.kind, .hostedSDK,
                "\(runner) is funded by a provider key AND spawnable — a run can now be "
                    + "refused for money, and DOS-mac-unrendered-states §9 says to prove it "
                    + "end to end through RunDispatcher rather than through the authority alone"
            )
        }
    }
}
