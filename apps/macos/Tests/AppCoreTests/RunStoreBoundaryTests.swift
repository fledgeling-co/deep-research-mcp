import XCTest
@testable import AppCore

/// The brief's fifth acceptance item: "The UI cannot corrupt an in-flight run
/// (lifeline file-contract pattern)." These are the tests that hold it.
final class RunStoreBoundaryTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-boundary-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - The writer cannot be redirected

    func testEveryIntentKindWritesInsideTheIntentsDirectory() throws {
        let writer = IntentWriter(paths: paths)
        for kind in Intent.Kind.allCases {
            let (_, destination) = writer.compose(kind)
            XCTAssertTrue(
                RunStoreBoundary.isWithinIntents(destination, paths: paths),
                "\(kind.rawValue) resolved outside the intents directory"
            )
            XCTAssertFalse(
                RunStoreBoundary.touchesRunStore(destination, paths: paths),
                "\(kind.rawValue) resolved into the run store"
            )
        }
    }

    /// A payload is attacker-adjacent input in the sense that matters here: it is
    /// the only caller-supplied data on the write path. It must not be able to
    /// influence the filename.
    func testAPayloadCannotInfluenceTheDestinationPath() throws {
        let writer = IntentWriter(paths: paths)
        let hostile = [
            "name": "../../runs/journal.json",
            "path": "/etc/passwd",
            "id": "../../../../tmp/escape",
        ]
        let (_, destination) = writer.compose(.renameDevice, payload: hostile)
        XCTAssertTrue(RunStoreBoundary.isWithinIntents(destination, paths: paths))
        XCTAssertEqual(destination.deletingLastPathComponent().lastPathComponent, "intents")
    }

    func testTraversalOutOfTheIntentsDirectoryIsRejected() {
        let escape = paths.intentsDirectory
            .appendingPathComponent("..", isDirectory: true)
            .appendingPathComponent("runs", isDirectory: true)
            .appendingPathComponent("journal.json")
        XCTAssertFalse(RunStoreBoundary.isWithinIntents(escape, paths: paths))
        XCTAssertTrue(RunStoreBoundary.touchesRunStore(escape, paths: paths))
    }

    func testTheIntentsDirectoryItselfIsNotAValidDestination() {
        XCTAssertFalse(RunStoreBoundary.isWithinIntents(paths.intentsDirectory, paths: paths))
    }

    func testTheStatusFileIsReadOnlyToTheShell() {
        XCTAssertTrue(RunStoreBoundary.isReadOnlyToShell(paths.statusFile, paths: paths))
        XCTAssertFalse(RunStoreBoundary.isWithinIntents(paths.statusFile, paths: paths))
    }

    // MARK: - Writing is real and atomic

    func testRecordingAnIntentWritesADecodableFileAndNothingElse() throws {
        let writer = IntentWriter(paths: paths)
        let intent = try writer.record(.startResearch, payload: ["question": "why"])

        let files = try FileManager.default.contentsOfDirectory(
            at: paths.intentsDirectory, includingPropertiesForKeys: nil
        )
        XCTAssertEqual(files.count, 1)

        let decoded = try JSONDecoder().decode(Intent.self, from: Data(contentsOf: files[0]))
        XCTAssertEqual(decoded, intent)
        XCTAssertEqual(decoded.kind, .startResearch)
        XCTAssertEqual(decoded.payload["question"], "why")
        XCTAssertEqual(decoded.version, Intent.currentVersion)

        // Nothing was created outside the intents directory.
        let rootContents = try FileManager.default.contentsOfDirectory(
            at: root, includingPropertiesForKeys: nil
        )
        XCTAssertEqual(rootContents.map(\.lastPathComponent), ["intents"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.statusFile.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.runStoreDirectory.path))
    }

    func testTheFilenameSortsChronologicallyAndCarriesTheID() throws {
        // Two fixed clocks rather than a captured var: the closure is @Sendable and
        // capturing a mutable local is an error under the Swift 6 language mode.
        let early = IntentWriter(
            paths: paths, now: { Date(timeIntervalSince1970: 1_000) }, makeID: { "fixed-id" }
        )
        let late = IntentWriter(
            paths: paths, now: { Date(timeIntervalSince1970: 2_000) }, makeID: { "fixed-id" }
        )
        let (_, first) = early.compose(.startResearch)
        let (_, second) = late.compose(.startResearch)
        XCTAssertEqual(first.lastPathComponent, "1000000-fixed-id.json")
        XCTAssertEqual(second.lastPathComponent, "2000000-fixed-id.json")
        XCTAssertLessThan(first.lastPathComponent, second.lastPathComponent)
    }

    func testRecordingCreatesTheIntentsDirectoryOnFirstUse() throws {
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.intentsDirectory.path))
        try IntentWriter(paths: paths).record(.shellDidActivate)
        XCTAssertTrue(FileManager.default.fileExists(atPath: paths.intentsDirectory.path))
    }

    /// Two intents recorded in the same millisecond must not collide.
    func testTwoIntentsInTheSameMillisecondProduceDistinctFiles() throws {
        let clock = Date(timeIntervalSince1970: 42)
        let writer = IntentWriter(paths: paths, now: { clock })
        try writer.record(.startResearch)
        try writer.record(.startResearch)
        let files = try FileManager.default.contentsOfDirectory(
            at: paths.intentsDirectory, includingPropertiesForKeys: nil
        )
        XCTAssertEqual(files.count, 2)
    }

    // MARK: - Default paths

    func testTheDefaultRootIsDotDossierInTheHomeDirectory() {
        let home = URL(fileURLWithPath: "/Users/example")
        let paths = ShellPaths.default(home: home)
        XCTAssertEqual(paths.root.path, "/Users/example/.dossier")
        XCTAssertEqual(paths.statusFile.path, "/Users/example/.dossier/status.json")
        XCTAssertEqual(paths.intentsDirectory.path, "/Users/example/.dossier/intents")
    }
}
