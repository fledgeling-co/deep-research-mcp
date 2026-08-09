import XCTest
import AppCore
import DossierRunners
@testable import DossierRunLifecycle

/// The ticker, without waiting five seconds to find out whether it ticks.
final class HostTickerTests: XCTestCase {
    private var root: URL!
    private var paths: ShellPaths!
    private var storePaths: RunStorePaths!
    private var now: Date!

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-ticker-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
        storePaths = RunStorePaths(shell: paths)
        now = Date(timeIntervalSince1970: 1_700_000_000)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private final class FakeScheduler: TickScheduling {
        private(set) var interval: TimeInterval?
        private(set) var stopped = false
        private var body: (() -> Void)?

        func start(every interval: TimeInterval, _ body: @escaping () -> Void) {
            self.interval = interval
            self.body = body
        }

        func stop() {
            stopped = true
            body = nil
        }

        /// Fire the timer by hand, as many times as the test wants.
        func fire(_ times: Int = 1) {
            for _ in 0..<times { body?() }
        }
    }

    private func makeHost() -> RunHost {
        let engine = RunEngine(
            journal: RunJournal(paths: storePaths),
            writer: StatusWriter(paths: paths, now: { self.now }),
            inbox: IntentInbox(paths: paths),
            clock: { self.now },
            jitter: { _ in 0 },
            zoneOffset: 0
        )
        let dispatcher = RunDispatcher(
            engine: engine,
            spawner: HostFakeSpawner(),
            transcript: RunTranscript(paths: storePaths),
            probe: { [] },
            ambientEnvironment: [:],
            clock: { self.now },
            terminateGrace: 0
        )
        return RunHost(
            dispatcher: dispatcher,
            inbox: IntentInbox(paths: paths),
            availability: RunnerAvailabilityCache(probe: { [] }),
            clock: { self.now },
            machine: { StatusSnapshot.Machine(id: "m1", name: "Studio Mac", keyed: false) }
        )
    }

    private func statusWrittenAt() throws -> Int {
        let data = try Data(contentsOf: paths.statusFile)
        return try JSONDecoder().decode(StatusSnapshot.self, from: data).updatedAt
    }

    // MARK: - It schedules, at the cadence the rest of the product uses

    func testStartingSchedulesAtFiveSeconds() {
        let scheduler = FakeScheduler()
        HostTicker(host: makeHost(), scheduler: scheduler).start()
        XCTAssertEqual(scheduler.interval, 5)
        XCTAssertEqual(HostTicker.interval, ShellStore_pollIntervalMirror)
    }

    /// Without an immediate tick, an app launched with an intent already waiting
    /// sits for five seconds doing nothing visible, which reads exactly like a
    /// product that did not hear the button.
    func testStartingPublishesAtOnceRatherThanAfterTheFirstInterval() throws {
        let scheduler = FakeScheduler()
        HostTicker(host: makeHost(), scheduler: scheduler).start()
        XCTAssertTrue(FileManager.default.fileExists(atPath: paths.statusFile.path))
    }

    func testEachScheduledFireAdvancesTheHost() throws {
        let scheduler = FakeScheduler()
        let ticker = HostTicker(host: makeHost(), scheduler: scheduler)
        ticker.start()

        let first = try statusWrittenAt()
        now = now.addingTimeInterval(5)
        scheduler.fire()
        XCTAssertGreaterThan(try statusWrittenAt(), first, "a scheduled fire did nothing")
    }

    func testStoppingStopsTheSchedule() throws {
        let scheduler = FakeScheduler()
        let ticker = HostTicker(host: makeHost(), scheduler: scheduler)
        ticker.start()
        ticker.stop()

        XCTAssertTrue(scheduler.stopped)
        let at = try statusWrittenAt()
        now = now.addingTimeInterval(60)
        scheduler.fire(5)
        XCTAssertEqual(try statusWrittenAt(), at, "a stopped ticker kept ticking")
    }

    /// The real scheduler runs on `.common`, not `.default`. On the default mode a
    /// timer stops firing while a menu is open — so the one moment a person is
    /// most likely to be holding the menu bar open, watching a run, is the one
    /// where retries would quietly stop happening.
    func testTheRealSchedulerStartsAndStopsWithoutLeavingATimerBehind() {
        let scheduler = RunLoopTickScheduler()
        var fired = 0
        scheduler.start(every: 0.01) { fired += 1 }
        scheduler.stop()
        let settled = fired
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        XCTAssertEqual(fired, settled, "the invalidated timer kept firing")
    }
}

/// `ShellStore.pollInterval` lives in `AppMain`, which is not an SPM target and
/// cannot be imported here. Mirrored as a constant so the cadence claim is still
/// asserted rather than only written in a comment.
private let ShellStore_pollIntervalMirror: TimeInterval = 5
