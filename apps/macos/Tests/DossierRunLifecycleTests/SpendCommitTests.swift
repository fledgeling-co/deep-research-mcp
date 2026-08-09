import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The commitment, the release, and the one interaction that makes a `$0`
/// reservation dangerous if it is modelled carelessly.
final class SpendCommitTests: XCTestCase {

    // MARK: - Harness

    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-spend-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func makeEngine() -> RunEngine {
        RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths, now: { self.now }),
            inbox: IntentInbox(paths: paths),
            clock: { self.now },
            jitter: { _ in 0 },
            zoneOffset: 0
        )
    }

    private func start(
        _ engine: RunEngine,
        tier: RunTier = .fast,
        members: [(id: String, label: String)] = [("m1", "claude-cli")]
    ) -> String {
        engine.start(RunEngine.StartRequest(
            intentId: "11111111-2222-3333-4444-555555555555",
            title: "Vector DB memory claims",
            question: "What do vector database vendors claim about memory?",
            runnerLine: "claude-cli · \(tier.rawValue)",
            targetName: "Studio Mac",
            originDeviceId: "d1",
            estimateLowCents: 100,
            estimateHighCents: 300,
            tier: tier,
            members: members
        )).runId
    }

    private func kinds(_ runId: String) -> [RunEvent.Kind] {
        RunJournal(paths: storePaths).load(runId: runId).events.map(\.kind)
    }

    // MARK: - Ordering

    /// A1. The reservation is on disk before the dispatch it authorises.
    ///
    /// Asserted on the journal's own order rather than on a spy: the ordering
    /// claim is about what survives a crash, and only the file can answer that.
    func testTheReservationIsJournalledBeforeTheDispatch() {
        let engine = makeEngine()
        let runId = start(engine)

        engine.commitSpend(runId: runId, memberId: "m1", cents: 300)
        engine.dispatched(runId: runId, memberId: "m1", detail: "running")

        let order = kinds(runId)
        let committed = order.firstIndex(of: .spendCommitted)
        let dispatched = order.firstIndex(of: .memberDispatched)
        XCTAssertNotNil(committed)
        XCTAssertNotNil(dispatched)
        XCTAssertLessThan(committed!, dispatched!)
    }

    // MARK: - Idempotence

    /// A7. Two dispatches of one member reserve once.
    ///
    /// A retry, a tick after recovery, or an intent replayed across a restart all
    /// reach this path a second time. Reserving twice would debit a budget for a
    /// single dispatch, and the ceiling would then refuse a run it should allow.
    func testASecondCommitDoesNotReserveTwice() throws {
        let engine = makeEngine()
        let runId = start(engine)

        XCTAssertEqual(engine.commitSpend(runId: runId, memberId: "m1", cents: 300), 300)
        XCTAssertEqual(engine.commitSpend(runId: runId, memberId: "m1", cents: 300), 300)

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.committedCents, 300)
        XCTAssertEqual(record.members[0].committedCents, 300)
        XCTAssertEqual(kinds(runId).filter { $0 == .spendCommitted }.count, 1)
    }

    /// The idempotence survives a restart, which is the case that matters: the
    /// in-memory guard is worthless if a revived engine cannot see the reservation.
    func testTheReservationIsStillHeldAfterARestart() throws {
        let engine = makeEngine()
        let runId = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 300)

        let revived = makeEngine()
        revived.recover()

        XCTAssertEqual(revived.commitSpend(runId: runId, memberId: "m1", cents: 300), 300)
        XCTAssertEqual(kinds(runId).filter { $0 == .spendCommitted }.count, 1)
    }

    // MARK: - Release

    /// A5. A dispatch that never happened gives the money back.
    func testReleasingReturnsTheReservationAndZeroesTheMember() throws {
        let engine = makeEngine()
        let runId = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 300)

        let released = engine.releaseSpend(runId: runId, memberId: "m1", reason: "could not start")
        XCTAssertEqual(released, 300)

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.members[0].committedCents, 0)
        XCTAssertEqual(record.committedCents, 0)
    }

    /// A8. The cloud's "found no open commitment" branch, decided for this side.
    ///
    /// Releasing what was never reserved subtracts money the ledger never added.
    /// It appends nothing, and returns `0` so the no-op is assertable rather than
    /// assumed.
    func testReleasingWithNoOpenCommitmentDoesNothingAndSaysSo() {
        let engine = makeEngine()
        let runId = start(engine)

        XCTAssertEqual(engine.releaseSpend(runId: runId, memberId: "m1", reason: "none"), 0)
        XCTAssertFalse(kinds(runId).contains(.spendReleased))

        // And again after a commit/release round trip, so the guard is on the
        // open reservation rather than on "has never committed".
        engine.commitSpend(runId: runId, memberId: "m1", cents: 300)
        XCTAssertEqual(engine.releaseSpend(runId: runId, memberId: "m1", reason: "first"), 300)
        XCTAssertEqual(engine.releaseSpend(runId: runId, memberId: "m1", reason: "second"), 0)
        XCTAssertEqual(kinds(runId).filter { $0 == .spendReleased }.count, 1)
    }

    // MARK: - Settlement

    /// A5. A run that ends without ever dispatching does not strand its money.
    func testSettlingReleasesAReservationThatNeverDispatched() throws {
        let engine = makeEngine()
        let runId = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 300)

        // Cancelled before anything spawned — the crash-in-the-gap shape, and
        // the one the brief calls out.
        _ = engine.cancel(runId: runId)

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.members[0].committedCents, 0)
        XCTAssertEqual(record.committedCents, 0)
        XCTAssertTrue(kinds(runId).contains(.spendReleased))
    }

    /// A6. The other half, and the half a careless release would break.
    ///
    /// `dossier-macos-mock.html:710` — "Cancelled after 4 minutes — the estimate
    /// already committed is not refunded." A member that got a child keeps its
    /// estimate however the run ended.
    func testARunThatExecutedKeepsItsReservationWhenCancelled() throws {
        let engine = makeEngine()
        let runId = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 300)
        engine.dispatched(runId: runId, memberId: "m1", detail: "running")

        _ = engine.cancel(runId: runId)

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.members[0].committedCents, 300)
        XCTAssertFalse(kinds(runId).contains(.spendReleased))
    }

    /// Same rule through a failure rather than a cancellation.
    func testARunThatExecutedKeepsItsReservationWhenItFails() throws {
        let engine = makeEngine()
        let runId = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 300)
        engine.dispatched(runId: runId, memberId: "m1", detail: "running")

        _ = engine.failed(
            runId: runId, memberId: "m1",
            evidence: FailureEvidence(stderr: "read ECONNRESET"),
            phase: .dispatching
        )

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.members[0].committedCents, 300)
    }

    /// The settlement is the last word on the run: the release lands before it,
    /// so a reader that stops at `settled` sees the final position.
    func testTheReleaseIsJournalledBeforeTheSettlement() {
        let engine = makeEngine()
        let runId = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 300)
        _ = engine.cancel(runId: runId)

        let order = kinds(runId)
        let released = order.firstIndex(of: .spendReleased)
        let settled = order.firstIndex(of: .settled)
        XCTAssertNotNil(released)
        XCTAssertNotNil(settled)
        XCTAssertLessThan(released!, settled!)
    }

    // MARK: - The $0 path

    /// A3. The sharp edge.
    ///
    /// `RecoveryGuard`'s money rule hard-fails a `.dispatching` failure whose
    /// spend is committed, because re-dispatching would buy a second report. A
    /// subscription CLI commits `$0` — nothing is bought, so a crash must still
    /// retry under the 30-attempt budget. Latching the flag on any commitment at
    /// all would delete that resilience for every free run.
    func testAFreeReservationDoesNotDisarmRecovery() throws {
        let engine = makeEngine()
        let runId = start(engine)

        XCTAssertEqual(engine.commitSpend(runId: runId, memberId: "m1", cents: 0), 0)
        engine.dispatched(runId: runId, memberId: "m1", detail: "running")

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertFalse(record.members[0].spendCommitted, "a $0 reservation buys nothing")

        _ = engine.failed(
            runId: runId, memberId: "m1",
            evidence: FailureEvidence(stderr: "Something went wrong (code 7)"),
            phase: .dispatching
        )
        XCTAssertEqual(engine.record(runId)?.members[0].state, .retrying)
    }

    /// The event is written even at `$0`, so the free path and the metered path
    /// are one path. A skipped call would make the metered branch first run in
    /// production.
    func testAFreeReservationStillWritesItsEvent() {
        let engine = makeEngine()
        let runId = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 0)
        XCTAssertTrue(kinds(runId).contains(.spendCommitted))
    }

    /// And the contrast: a real reservation does disarm it, which is the
    /// behaviour `RunStoreTests` already pins and this must not change.
    func testAPaidReservationStillDisarmsRecovery() throws {
        let engine = makeEngine()
        let runId = start(engine)
        engine.commitSpend(runId: runId, memberId: "m1", cents: 300)
        engine.dispatched(runId: runId, memberId: "m1", detail: "running")

        _ = engine.failed(
            runId: runId, memberId: "m1",
            evidence: FailureEvidence(stderr: "Something went wrong (code 7)"),
            phase: .dispatching
        )
        XCTAssertEqual(engine.record(runId)?.members[0].state, .failed)
    }

    // MARK: - The tier, and older journals

    func testTheTierReachesTheRecord() throws {
        let engine = makeEngine()
        let runId = start(engine, tier: .max)
        XCTAssertEqual(engine.record(runId)?.tier, .max)
    }

    /// A journal written before `tier` existed still replays.
    ///
    /// Swift's synthesised decoder uses `decode` — not `decodeIfPresent` — for a
    /// non-optional property even when it has a default, so a non-optional `tier`
    /// would throw on every pre-existing run and lose work that demonstrably
    /// happened. This is that regression, written down.
    func testAJournalWithNoTierStillReplays() throws {
        let runId = "run_legacy"
        let directory = try XCTUnwrap(storePaths.directory(for: runId))
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

        // `meta` exactly as it was serialised before this feature: no `tier` key.
        let legacy = """
        {"at":1700000000000,"detail":"run created — 1 member","kind":"created",\
        "meta":{"estimateHighCents":300,"estimateLowCents":100,"originDeviceId":"d1",\
        "question":"q","runnerLine":"claude-cli · fast","targetName":"Studio Mac",\
        "title":"Older run"},"seq":1}
        {"at":1700000000000,"detail":"claude-cli","kind":"memberAdded","memberId":"m1","seq":2}
        """
        try (legacy + "\n").write(
            to: try XCTUnwrap(storePaths.journal(for: runId)), atomically: true, encoding: .utf8
        )

        let engine = makeEngine()
        let integrity = engine.recover()
        XCTAssertEqual(integrity[runId], .clean, "an older journal must still be readable")

        let record = try XCTUnwrap(engine.record(runId))
        XCTAssertEqual(record.title, "Older run")
        XCTAssertEqual(record.estimateHighCents, 300)
        XCTAssertNil(record.tier)
        XCTAssertEqual(record.members.count, 1)
    }
}
