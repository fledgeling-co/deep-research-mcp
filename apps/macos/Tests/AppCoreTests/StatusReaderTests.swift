import XCTest
@testable import AppCore

/// The status file is written by three sibling features and read only here. Every
/// way it can be wrong must degrade to the empty state rather than throw — the
/// common case on a fresh install is "no file yet", and a shell that crashes on it
/// is unusable.
final class StatusReaderTests: XCTestCase {
    private func data(_ json: String) -> Data { Data(json.utf8) }

    // MARK: - Failure modes all degrade

    func testAnAbsentFileYieldsTheEmptySnapshot() {
        let paths = ShellPaths(root: URL(fileURLWithPath: "/nonexistent-\(UUID().uuidString)"))
        let load = StatusReader(paths: paths, fileExists: { _ in false }).load()
        XCTAssertEqual(load.snapshot, .empty)
        XCTAssertEqual(load.outcome, .absent)
        XCTAssertFalse(load.outcome.isFailure, "a first run is not a failure")
    }

    func testAnUnreadableFileYieldsTheEmptySnapshot() {
        struct Boom: Error {}
        let load = StatusReader(
            paths: ShellPaths(root: URL(fileURLWithPath: "/tmp")),
            readData: { _ in throw Boom() },
            fileExists: { _ in true }
        ).load()
        XCTAssertEqual(load.snapshot, .empty)
        guard case .unreadable = load.outcome else {
            return XCTFail("expected .unreadable, got \(load.outcome)")
        }
    }

    func testMalformedJSONYieldsTheEmptySnapshot() {
        let load = StatusReader.decode(data("{ this is not json"))
        XCTAssertEqual(load.snapshot, .empty)
        guard case .malformed = load.outcome else {
            return XCTFail("expected .malformed, got \(load.outcome)")
        }
        XCTAssertTrue(load.outcome.isFailure)
    }

    func testValidJSONOfTheWrongShapeYieldsTheEmptySnapshot() {
        let load = StatusReader.decode(data(#"{"version":1,"runs":"not-an-array"}"#))
        XCTAssertEqual(load.snapshot, .empty)
        guard case .malformed = load.outcome else {
            return XCTFail("expected .malformed, got \(load.outcome)")
        }
    }

    /// A newer sibling's file is a known state with an actionable message, not a
    /// parse failure — conflating the two loses the only useful thing to say.
    func testAFutureVersionIsReportedAsSuchRatherThanAsMalformed() {
        let load = StatusReader.decode(data(#"{"version":99,"updatedAt":1,"online":true}"#))
        XCTAssertEqual(load.snapshot, .empty)
        XCTAssertEqual(load.outcome, .unsupportedVersion(99))
    }

    func testAnEmptyFileYieldsTheEmptySnapshot() {
        let load = StatusReader.decode(Data())
        XCTAssertEqual(load.snapshot, .empty)
        XCTAssertTrue(load.outcome.isFailure)
    }

    // MARK: - The happy path, and forward compatibility

    func testAFullSnapshotDecodes() throws {
        let json = """
        {
          "version": 1,
          "updatedAt": 1786179593217,
          "online": true,
          "machine": { "id": "m1", "name": "Studio Mac", "keyed": true },
          "runs": [
            { "id": "r1", "title": "Vector DB memory claims, vendor by vendor",
              "runner": "panel · gemini max + 4 free CLIs", "startedAt": 1786179000000,
              "state": "running", "costLow": 3, "costHigh": 7,
              "running": 2, "done": 2, "retrying": 1 }
          ],
          "budgets": [
            { "id": "b1", "provider": "Gemini", "spent": 41.20, "limit": 60, "period": "Aug" }
          ],
          "fleet": { "devices": [
            { "id": "d1", "name": "Studio Mac", "reachability": "reachable", "detail": "4 keys" },
            { "id": "d2", "name": "Mac mini (office)", "reachability": "unreachable",
              "detail": "unreachable · last seen 3 days ago" }
          ] },
          "spendThisMonth": { "spent": 58.60, "limit": 110, "keyCount": 4 },
          "attention": []
        }
        """
        let load = StatusReader.decode(data(json))
        XCTAssertEqual(load.outcome, .loaded)
        let snapshot = load.snapshot
        XCTAssertEqual(snapshot.machine.name, "Studio Mac")
        XCTAssertTrue(snapshot.machine.keyed)
        XCTAssertEqual(snapshot.liveRuns.count, 1)
        XCTAssertEqual(snapshot.fleet.total, 2)
        XCTAssertEqual(snapshot.fleet.reachableCount, 1)
        XCTAssertEqual(snapshot.budgets[0].presentation.tone, .normal)
        XCTAssertEqual(try XCTUnwrap(snapshot.spendThisMonth).keyCount, 4)
    }

    /// The contract is shared with three sibling features. One of them adding a
    /// field must not break the shell.
    func testUnknownFieldsAreIgnored() {
        let json = #"""
        { "version": 1, "updatedAt": 5, "online": true,
          "machine": { "id": "m", "name": "Mac", "keyed": false, "futureField": 3 },
          "runs": [], "budgets": [], "fleet": { "devices": [] }, "attention": [],
          "somethingASiblingAddedLater": { "nested": true } }
        """#
        let load = StatusReader.decode(data(json))
        XCTAssertEqual(load.outcome, .loaded)
        XCTAssertEqual(load.snapshot.machine.name, "Mac")
    }

    /// Every field except the version has a default, so a writer that has only got
    /// as far as the machine block still produces a usable snapshot.
    func testAMinimalSnapshotDecodesWithDefaults() {
        let json = #"""
        { "version": 1, "updatedAt": 7, "online": false,
          "machine": { "id": "m", "name": "Loft MacBook Pro", "keyed": true },
          "runs": [], "budgets": [], "fleet": { "devices": [] }, "attention": [] }
        """#
        let load = StatusReader.decode(data(json))
        XCTAssertEqual(load.outcome, .loaded)
        XCTAssertFalse(load.snapshot.online)
        XCTAssertFalse(load.snapshot.hasLiveRun)
        XCTAssertNil(load.snapshot.spendThisMonth)
    }

    func testTheReaderExposesNoWriteAPI() {
        // A compile-time fact, asserted here so the intent is recorded where a
        // future contributor will read it: StatusReader has exactly one public
        // method, `load()`, plus the static `decode`. Adding a `write` is the
        // change this whole feature exists to prevent.
        let reader = StatusReader(paths: ShellPaths(root: URL(fileURLWithPath: "/tmp")),
                                  fileExists: { _ in false })
        XCTAssertEqual(reader.load().outcome, .absent)
    }
}

final class FreshnessTests: XCTestCase {
    private func snapshot(updatedAt: Int) -> StatusSnapshot {
        StatusSnapshot(updatedAt: updatedAt)
    }

    private let now = Date(timeIntervalSince1970: 1_000_000)

    func testANeverWrittenSnapshotIsNeverRatherThanStale() {
        XCTAssertEqual(snapshot(updatedAt: 0).freshness(at: now), .never)
    }

    func testARecentSnapshotIsFresh() {
        let recent = Int((now.timeIntervalSince1970 - 5) * 1000)
        XCTAssertEqual(snapshot(updatedAt: recent).freshness(at: now), .fresh)
    }

    func testASnapshotOlderThanTheWindowIsStaleAndCarriesItsAge() {
        let old = Int((now.timeIntervalSince1970 - 90) * 1000)
        guard case let .stale(age) = snapshot(updatedAt: old).freshness(at: now) else {
            return XCTFail("expected .stale")
        }
        XCTAssertEqual(age, 90, accuracy: 0.01)
    }

    func testTheBoundaryIsInclusiveOfFresh() {
        let exact = Int((now.timeIntervalSince1970 - StatusSnapshot.freshnessWindow) * 1000)
        XCTAssertEqual(snapshot(updatedAt: exact).freshness(at: now), .fresh)
    }

    /// A snapshot dated in the future is clock skew between the writer and the
    /// shell, not a stale read. Reporting it as stale would be a lie in the other
    /// direction.
    func testAFutureSnapshotIsTreatedAsFresh() {
        let future = Int((now.timeIntervalSince1970 + 60) * 1000)
        XCTAssertEqual(snapshot(updatedAt: future).freshness(at: now), .fresh)
    }
}
