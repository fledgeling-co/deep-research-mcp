import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The producer. Before this, `RunHost.budgetLimits` defaulted to `{ [] }` and
/// nothing in the product ever supplied one — so `BudgetGuard` had nothing to
/// refuse against and the whole refuse-before-spend path was reachable only from
/// `SpendLedgerTests`. This suite is about the half that makes it reachable from
/// the app.
final class BudgetLimitStoreTests: XCTestCase {

    private var root: URL!
    private var paths: ShellPaths!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-budget-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func store() -> BudgetLimitStore { BudgetLimitStore(paths: paths) }

    private func payload(
        provider: String = "vercel",
        limitCents: String? = "2500",
        warnThreshold: String? = nil,
        period: String? = nil
    ) -> [String: String] {
        var out = [IntentPayload.provider: provider]
        if let limitCents { out[IntentPayload.limitCents] = limitCents }
        if let warnThreshold { out[IntentPayload.warnThreshold] = warnThreshold }
        if let period { out[IntentPayload.period] = period }
        return out
    }

    // MARK: - The bounds are the contract's, not this file's

    /// CP §6.10, and the reason `KeyStorageParityTests` exists: two internally
    /// consistent implementations of one rule diverge silently. A Mac that
    /// accepted a ceiling `apps/api` rejects is a Mac whose budget stops meaning
    /// the same thing the moment anything syncs.
    func testEveryBoundEqualsTheTypeScriptLiteral() throws {
        let source = try contractSource()

        XCTAssertEqual(
            try number(named: "MAX_LIMIT_CENTS", in: source),
            Double(BudgetLimitRequest.maximumLimitCents),
            "the ceiling cap drifted from packages/contract"
        )
        XCTAssertEqual(
            try number(named: "MIN_WARN_THRESHOLD", in: source),
            BudgetLimitRequest.minimumWarnThreshold
        )
        XCTAssertEqual(
            try number(named: "DEFAULT_WARN_THRESHOLD", in: source),
            BudgetLimitRequest.defaultWarnThreshold
        )
        XCTAssertEqual(
            try selectablePeriods(in: source),
            BudgetLimitRequest.selectablePeriods.map(\.rawValue),
            "the set a write may name drifted from SELECTABLE_BUDGET_PERIODS"
        )
    }

    /// The editor restates the cap so `AppCore` need not depend on the lifecycle
    /// target. A restatement that is not pinned is a second opinion.
    func testTheEditorsCapAgreesWithTheRequestsCap() {
        XCTAssertEqual(BudgetEditorModel.maximumLimitCents, BudgetLimitRequest.maximumLimitCents)
    }

    // MARK: - Parsing

    func testAValidPayloadBecomesACeiling() throws {
        let request = try XCTUnwrap(try? BudgetLimitRequest.parse(payload()).get())
        XCTAssertEqual(request.provider, .vercel)
        XCTAssertEqual(request.limitCents, 2500)
        XCTAssertEqual(request.warnThreshold, BudgetLimitRequest.defaultWarnThreshold)
        XCTAssertEqual(request.period, .calendarMonth)
    }

    /// An absent ceiling is refused rather than defaulted. A `setBudget` with no
    /// limit is not a request to clear one — an explicit `0` is — and picking
    /// between the two readings is guessing about money.
    func testAnAbsentLimitIsRefusedRatherThanTreatedAsZero() {
        guard case .failure = BudgetLimitRequest.parse(payload(limitCents: nil)) else {
            return XCTFail("an absent limit must not become a ceiling of any kind")
        }
    }

    func testAZeroLimitClearsRatherThanRefusingEveryRun() throws {
        let request = try BudgetLimitRequest.parse(payload(limitCents: "0")).get()
        XCTAssertNil(request.limit, "zero is an ABSENT budget, never a ceiling of zero")
    }

    func testALimitAboveTheCapIsRefusedWithTheOldOneIntact() throws {
        let store = store()
        try store.apply(try BudgetLimitRequest.parse(payload()).get())

        let tooBig = payload(limitCents: String(BudgetLimitRequest.maximumLimitCents + 1))
        guard case let .failure(refusal) = BudgetLimitRequest.parse(tooBig) else {
            return XCTFail("a ceiling above the cap must be refused")
        }
        XCTAssertTrue(refusal.message.contains("Nothing was changed"))
        XCTAssertEqual(store.limits().first?.limitCents, 2500, "the old ceiling must survive")
    }

    func testAThresholdOutsideTheContractsRangeIsRefused() {
        for value in ["0.4", "1", "1.2", "-0.5"] {
            guard case .failure = BudgetLimitRequest.parse(payload(warnThreshold: value)) else {
                return XCTFail("\(value) is outside [0.5, 1) and must be refused")
            }
        }
        XCTAssertNoThrow(try BudgetLimitRequest.parse(payload(warnThreshold: "0.9")).get())
    }

    /// The decode vocabulary carries three periods so a shipped client can read
    /// one it cannot choose. The **write** vocabulary carries one, and
    /// `packages/contract` records that widening the accepted set before a picker
    /// existed was a reachable 500.
    func testAPeriodOutsideTheSelectableSetIsRefusedEvenThoughItDecodes() {
        XCTAssertNotNil(BudgetPeriod(rawValue: "rolling-30d"), "it must still DECODE")
        guard case .failure = BudgetLimitRequest.parse(payload(period: "rolling-30d")) else {
            return XCTFail("a period a budget cannot be written against must be refused")
        }
    }

    func testAnUnknownProviderIsRefusedAndNamesWhatWasSent() {
        guard case let .failure(refusal) = BudgetLimitRequest.parse(payload(provider: "acme")) else {
            return XCTFail("an unknown provider must be refused")
        }
        XCTAssertTrue(refusal.message.contains("acme"))
    }

    // MARK: - The store

    func testACeilingSurvivesAReopen() throws {
        try store().apply(try BudgetLimitRequest.parse(payload()).get())
        XCTAssertEqual(store().limits(), [BudgetLimit(provider: .vercel, limitCents: 2500)])
    }

    func testClearingRemovesTheRowRatherThanStoringAZero() throws {
        let store = store()
        try store.apply(try BudgetLimitRequest.parse(payload()).get())
        try store.apply(try BudgetLimitRequest.parse(payload(limitCents: "0")).get())

        XCTAssertTrue(store.limits().isEmpty, "no budget must have one representation on disk")
        XCTAssertNil(store.stored(for: .vercel))
    }

    func testTheThresholdAndPeriodAreWhatTheEditorReopensOn() throws {
        try store().apply(try BudgetLimitRequest.parse(payload(warnThreshold: "0.9")).get())
        let stored = try XCTUnwrap(store().stored(for: .vercel))
        XCTAssertEqual(stored.warnThreshold, 0.9)
        XCTAssertEqual(stored.period, .calendarMonth)
    }

    /// An unreadable file is **no ceilings**, which is the state the product was
    /// already in. Throwing here would stop every run on a Mac whose disk hiccupped.
    func testACorruptFileMeansNoCeilingsRatherThanNoRuns() throws {
        try Data("{ not json".utf8).write(to: paths.budgetsFile)
        XCTAssertEqual(store().limits(), [])
    }

    /// A period this Mac has never heard of keeps the **ceiling** and loses only
    /// the editor's reopen state.
    ///
    /// This is the degradation, asserted rather than assumed
    /// (`spec-DOS-budget-period-picker` §6). `Row.period` is a `String` and
    /// `stored(for:)` guards with `BudgetPeriod(rawValue:)`, so an unknown value
    /// drops one row's *editor state* — it does not throw, and `limits()` never
    /// reads the period at all, so the budget carries on being enforced.
    ///
    /// The failure this rules out is the one this repo has now paid for three
    /// times: `DOS-ios-shell` (one missing `KeyStorageState` case emptied the
    /// whole spend screen), `DOS-mac-unrendered-states` (an unknown
    /// `Attention.Kind` degraded the entire `StatusSnapshot` to `.empty`), and
    /// the `LedgerState` fourth-state refusal. Making `Row.period` a
    /// `BudgetPeriod` would look like tidying and would lose every ceiling on
    /// the machine the first time a newer Mac wrote a period this one lacks.
    func testAnUnknownStoredPeriodKeepsTheCeilingAndDropsOnlyTheEditorState() throws {
        try Data("""
        {"version":1,"rows":[
          {"provider":"vercel","limitCents":2500,"warnThreshold":0.8,"period":"lunar-fortnight"},
          {"provider":"openai","limitCents":6000,"warnThreshold":0.8,"period":"calendar-month"}
        ]}
        """.utf8).write(to: paths.budgetsFile)

        // The money half survives: both ceilings are still refused against.
        XCTAssertEqual(
            store().limits().sorted { $0.limitCents < $1.limitCents },
            [
                BudgetLimit(provider: .vercel, limitCents: 2500),
                BudgetLimit(provider: .openai, limitCents: 6000),
            ].sorted { $0.limitCents < $1.limitCents },
            "an unrenderable period must not disarm a budget"
        )

        // Only the unreadable row's editor state is lost, and its neighbour is
        // untouched — the blast radius is one row, never the file.
        XCTAssertNil(store().stored(for: .vercel))
        XCTAssertEqual(store().stored(for: .openai)?.period, .calendarMonth)
    }

    /// The file the shell may not write. It needs no new guard — `IntentWriter`
    /// computes its own destination and `RunStoreBoundary` refuses anything
    /// outside `intents/` — and this asserts that the destination it would be
    /// refused for is the one this store uses.
    func testTheCeilingFileIsOutsideEverythingTheShellCanWrite() {
        XCTAssertFalse(RunStoreBoundary.isWithinIntents(paths.budgetsFile, paths: paths))
        XCTAssertFalse(RunStoreBoundary.touchesRunStore(paths.budgetsFile, paths: paths))
        XCTAssertFalse(RunStoreBoundary.isReadOnlyToShell(paths.budgetsFile, paths: paths))
    }

    // MARK: - The route

    private func router(with store: BudgetLimitStore?) -> IntentRouter {
        IntentRouter(
            dispatcher: RunDispatcher(engine: RunEngine(
                journal: RunJournal(paths: RunStorePaths(shell: paths)),
                writer: StatusWriter(paths: paths)
            )),
            machine: { .unknown },
            budgets: store
        )
    }

    private func intent(_ payload: [String: String]) -> Intent {
        Intent(createdAt: 0, kind: .setBudget, payload: payload)
    }

    func testTheRouteWritesTheCeilingAndSaysSo() throws {
        let store = store()
        let routing = router(with: store).route(intent(payload()))

        XCTAssertEqual(routing.outcome, .budgetSet(provider: "vercel", limitCents: 2500))
        XCTAssertEqual(store.limits().first?.limitCents, 2500)
        XCTAssertTrue(routing.actions.isEmpty, "a ceiling is not a run event")
    }

    func testClearingIsItsOwnOutcome() throws {
        let store = store()
        _ = router(with: store).route(intent(payload()))
        let routing = router(with: store).route(intent(payload(limitCents: "0")))

        XCTAssertEqual(routing.outcome, .budgetCleared(provider: "vercel"))
    }

    /// A9 in miniature: the refusal is a sentence, and it is the sentence the
    /// attention row renders.
    func testABadPayloadIsRefusedWithASentenceAndWritesNothing() throws {
        let store = store()
        let routing = router(with: store).route(intent(payload(limitCents: "twenty-five")))

        guard case let .refusedBudget(message) = routing.outcome else {
            return XCTFail("a payload that cannot become a ceiling must be refused, not dropped")
        }
        XCTAssertTrue(message.contains("Nothing was changed"))
        XCTAssertTrue(store.limits().isEmpty)
    }

    /// A host with no store still **consumes** the intent. `IntentInbox.pending()`
    /// re-reads and re-decodes every file on every tick, so an unconsumed intent
    /// is a cost paid twelve times a minute for ever.
    func testAHostWithNoStoreStillConsumesTheIntent() {
        let routing = router(with: nil).route(intent(payload()))
        XCTAssertEqual(routing.outcome, .ownedElsewhere(.setBudget))
    }

    // MARK: - Contract reading

    private func contractSource() throws -> String {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        return try String(
            contentsOf: repoRoot.appendingPathComponent("packages/contract/src/budget.ts"),
            encoding: .utf8
        )
    }

    /// `export const NAME = 100_000_000;` — underscores and a trailing comment
    /// both survive.
    private func number(named name: String, in source: String) throws -> Double {
        let marker = "export const \(name) = "
        let start = try XCTUnwrap(source.range(of: marker), "\(name) is gone from the contract")
        let rest = source[start.upperBound...]
        let literal = rest.prefix { "0123456789._".contains($0) }
            .replacingOccurrences(of: "_", with: "")
        return try XCTUnwrap(Double(literal), "\(name) is not a number")
    }

    private func selectablePeriods(in source: String) throws -> [String] {
        let marker = "export const SELECTABLE_BUDGET_PERIODS = ["
        let start = try XCTUnwrap(source.range(of: marker))
        let rest = source[start.upperBound...]
        let close = try XCTUnwrap(rest.range(of: "]"))
        return rest[..<close.lowerBound]
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " '\"\n")) }
            .filter { !$0.isEmpty }
    }
}
