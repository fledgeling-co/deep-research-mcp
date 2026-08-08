import XCTest
import AppCore
import DossierKit
@testable import DossierWidgets

/// The Mac's menu bar icon **is** the Mac's Live Activity, so it has to stop
/// breathing for the same reasons an Activity has to end.
final class MenuBarBreathTests: XCTestCase {

    private let epoch = Date(timeIntervalSince1970: 1_770_000_000)
    private func millis(_ d: Date) -> Int { Int(d.timeIntervalSince1970 * 1000) }

    private func snapshot(
        writtenAgo: TimeInterval,
        startedAgo: TimeInterval = 60,
        state: StatusSnapshot.RunState = .running,
        attention: [StatusSnapshot.Attention] = []
    ) -> StatusSnapshot {
        StatusSnapshot(
            updatedAt: millis(epoch.addingTimeInterval(-writtenAgo)),
            machine: .init(id: "m", name: "Studio Mac", keyed: true),
            runs: [
                .init(
                    id: "r1", title: "Vector DB memory claims", runner: "panel of 5",
                    startedAt: millis(epoch.addingTimeInterval(-startedAgo)),
                    state: state, running: 2, done: 2, retrying: 1
                )
            ],
            attention: attention
        )
    }

    func testItBreathesWhileARunIsGenuinelyLive() {
        XCTAssertEqual(MenuBarBreath.resolve(snapshot(writtenAgo: 2), now: epoch), .running)
        XCTAssertTrue(MenuBarState.running.breathes)
    }

    /// The failure, on the Mac. `MenuBarState.resolve(_:)` reads the run's state
    /// field and nothing else, so a dead writer leaves it breathing for ever.
    func testItStopsBreathingWhenTheWriterDies() {
        let stale = snapshot(writtenAgo: ActivityLifecycle.stallDeadline + 1)
        XCTAssertEqual(
            MenuBarState.resolve(stale), .running,
            "precondition: the shell's own rule still says running, which is the bug"
        )
        XCTAssertEqual(
            MenuBarBreath.resolve(stale, now: epoch), .idle,
            "a menu bar that breathes for ever is the stuck Live Activity, on the Mac"
        )
    }

    func testItStopsBreathingWhenARunOutlivesEveryPossibleRun() {
        // The watchdog a freshness check cannot see: the writer is alive and the
        // snapshot is one second old, while the run underneath has been live for
        // longer than any run can be.
        let wedged = snapshot(writtenAgo: 1, startedAgo: ActivityLifecycle.absoluteCeiling + 1)
        XCTAssertEqual(wedged.freshness(at: epoch), .fresh)
        XCTAssertEqual(MenuBarBreath.resolve(wedged, now: epoch), .idle)
    }

    func testAttentionStillWinsOverBreathing() {
        let attention = [StatusSnapshot.Attention(id: "a1", kind: .budget, message: "over")]
        XCTAssertEqual(
            MenuBarBreath.resolve(snapshot(writtenAgo: 2, attention: attention), now: epoch),
            .attention
        )
        XCTAssertEqual(
            MenuBarBreath.resolve(
                snapshot(writtenAgo: ActivityLifecycle.stallDeadline + 1, attention: attention),
                now: epoch
            ),
            .attention,
            "a stalled run does not clear an unrelated attention item"
        )
    }

    func testAnIdleSnapshotDoesNotBreathe() {
        XCTAssertEqual(MenuBarBreath.resolve(.empty, now: epoch), .idle)
    }

    /// One deadline, two surfaces. If these could disagree a user would see a
    /// breathing menu bar above a widget saying the run had stopped.
    func testTheMenuBarAndTheWidgetsStopAtTheSameMoment() {
        for writtenAgo in stride(from: 0.0, through: 600.0, by: 15.0) {
            let shell = snapshot(writtenAgo: writtenAgo)
            let widget = WidgetSnapshot(
                updatedAtMillis: shell.updatedAt,
                machineName: shell.machine.name,
                runs: [WidgetSnapshot.Run(
                    id: "r1", title: "Vector DB memory claims", runner: "panel of 5",
                    startedAtMillis: shell.runs[0].startedAt,
                    state: .running, running: 2, done: 2, retrying: 1
                )]
            )
            let breathing = MenuBarBreath.resolve(shell, now: epoch) == .running
            let widgetLive = WidgetEntries.paper(widget, family: .small, at: epoch).dot == .live
            XCTAssertEqual(breathing, widgetLive, "disagreed at snapshot age \(writtenAgo)s")
        }
    }
}

/// The Mac widget must hold no timeline logic of its own — that is what makes
/// "shared timeline code" a fact rather than an intention.
final class MacWidgetProviderTests: XCTestCase {

    func testTheProviderReducesThroughTheSharedEngine() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("dossier-mac-widget-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        let url = directory.appendingPathComponent("status.json")
        let json = """
        {"version":1,"updatedAt":1769999998000,"machine":{"id":"m","name":"Studio Mac","keyed":true},
         "runs":[{"id":"r1","title":"Vector DB memory claims","runner":"panel of 5",
                  "startedAt":1769999276000,"state":"running","costLow":3,"costHigh":7,
                  "running":2,"done":2,"retrying":1}],
         "budgets":[{"id":"b1","provider":"Gemini","spent":41.20,"limit":60,"period":"Aug","periodLong":"August"}],
         "fleet":{"devices":[]},"attention":[]}
        """
        try Data(json.utf8).write(to: url)

        let snapshot = WidgetSnapshotReader(url: url).load().snapshot
        let now = Date(timeIntervalSince1970: 1_770_000_000)
        let (entries, reload) = WidgetTimeline.paperEntries(
            for: snapshot, family: .macNotificationCentre, now: now
        )

        XCTAssertEqual(entries.count, 31, "the shared plan, not a Mac-specific one")
        XCTAssertEqual(reload, now.addingTimeInterval(WidgetTimeline.liveHorizon))
        XCTAssertEqual(entries[0].run?.progress.clock, "12:04")
        XCTAssertEqual(entries[0].budgets.first?.pair, "$41.20 / $60")
        XCTAssertNil(entries[0].report, "the Mac reduction drops the report block")
    }
}
