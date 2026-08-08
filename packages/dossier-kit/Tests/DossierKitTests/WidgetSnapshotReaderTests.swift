import XCTest
@testable import DossierKit

/// A widget extension is a separate process reading a file it may not find.
/// Every failure has to land on a state the design draws, because the system's
/// alternative is the blank tile the mock forbids.
final class WidgetSnapshotReaderTests: XCTestCase {

    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("dossier-widget-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: directory)
    }

    func testAMissingFileIsAFirstRunStateRatherThanAFailure() {
        let reader = WidgetSnapshotReader(url: directory.appendingPathComponent("status.json"))
        let (snapshot, outcome) = reader.load()
        XCTAssertEqual(outcome, .absent)
        XCTAssertEqual(snapshot, .never)
        XCTAssertEqual(
            ActivityLifecycle.staleness(ofSnapshotUpdatedAtMillis: snapshot.updatedAtMillis, now: Date()),
            .never,
            "never-written is not stale: there is no old number to mislabel"
        )
        // And it still renders something.
        let entry = WidgetEntries.paper(snapshot, family: .small, at: Date())
        XCTAssertFalse(entry.isBlank)
    }

    func testAMalformedFileIsReportedSeparatelyFromAMissingOne() throws {
        let url = directory.appendingPathComponent("status.json")
        try Data("this is not json".utf8).write(to: url)
        let (snapshot, outcome) = WidgetSnapshotReader(url: url).load()
        guard case .unreadable = outcome else {
            return XCTFail("a corrupt file must not read as an absent one — it is a bug somewhere")
        }
        XCTAssertEqual(snapshot, .never)
        XCTAssertFalse(WidgetEntries.paper(snapshot, family: .large, at: Date()).isBlank)
    }

    func testAValidFileDecodes() throws {
        let url = directory.appendingPathComponent("status.json")
        let json = """
        {"version":1,"updatedAt":1769999998000,"machine":{"id":"m","name":"Studio Mac","keyed":true},
         "runs":[{"id":"r1","title":"Vector DB memory claims","runner":"panel of 5",
                  "startedAt":1769999276000,"state":"running","running":2,"done":2,"retrying":1}],
         "budgets":[],"fleet":{"devices":[]},"attention":[]}
        """
        try Data(json.utf8).write(to: url)
        let (snapshot, outcome) = WidgetSnapshotReader(url: url).load()
        XCTAssertEqual(outcome, .read)
        XCTAssertEqual(snapshot.liveRun?.id, "r1")
        XCTAssertEqual(snapshot.machineName, "Studio Mac")
    }

    /// The bug this test exists for: `containerURL(forSecurityApplicationGroup‑
    /// Identifier:)` answers with a real-looking path for a group that was never
    /// provisioned, so a resolver that trusts it never reaches the fallback and
    /// points the widget at a directory nothing writes to. Presence decides,
    /// not plausibility.
    func testTheFallbackPathIsTheShellsOwnAndNotAThirdInvention() throws {
        let home = directory!
        let dossier = home.appendingPathComponent(".dossier", isDirectory: true)
        try FileManager.default.createDirectory(at: dossier, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: dossier.appendingPathComponent("status.json"))

        let bogusGroup = "group.invalid.\(UUID().uuidString)"
        let all = WidgetPaths.candidates(groupIdentifier: bogusGroup, homeDirectory: home)
        XCTAssertGreaterThan(all.count, 1, "the group container answers even when it does not exist")

        let resolved = WidgetPaths.statusFile(groupIdentifier: bogusGroup, homeDirectory: home)
        XCTAssertEqual(resolved?.path, dossier.appendingPathComponent("status.json").path,
                       "the file that actually exists wins")
    }

    func testWithNoFileAnywhereItPrefersWhereAProvisionedAppWouldWrite() {
        let home = URL(fileURLWithPath: "/Users/nobody")
        let bogusGroup = "group.invalid.\(UUID().uuidString)"
        let resolved = WidgetPaths.statusFile(groupIdentifier: bogusGroup, homeDirectory: home)
        let first = WidgetPaths.candidates(groupIdentifier: bogusGroup, homeDirectory: home).first
        XCTAssertEqual(resolved, first)
    }
}
