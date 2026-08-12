import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The two things `RunHost.TickReport` has always computed and nothing has ever
/// rendered: a refused request, and a progress report that could not be sent.
///
/// They are the same shape and they are **not** the same kind of fact, which is
/// what this suite is mostly about.
final class HostNoticesTests: XCTestCase {

    private let notPaired = "This Mac is not paired with a fleet."

    // MARK: - A8: two lifetimes

    /// A suppression is a standing condition. It recurs while its cause holds and
    /// disappears the instant the cause does — so nothing latches it, nothing has
    /// to expire it, and no retention window is invented.
    func testASuppressionDoesNotOutliveItsCause() {
        let notices = HostNotices()

        let while_ = notices.rows(refusals: [], suppressed: [notPaired])
        XCTAssertEqual(while_.map(\.kind), [.suppressed])
        XCTAssertEqual(while_.first?.message, notPaired)

        let after = notices.rows(refusals: [], suppressed: [])
        XCTAssertTrue(after.isEmpty, "a condition that stopped must stop being reported")
    }

    /// A refusal is an event. Nothing will say it again, so it is held — and a
    /// person who was away for six seconds still sees what did not happen.
    func testARefusalOutlivesTheTickItHappenedOn() {
        let notices = HostNotices()
        _ = notices.rows(refusals: ["That request carried no question."], suppressed: [])

        let later = notices.rows(refusals: [], suppressed: [])
        XCTAssertEqual(later.map(\.kind), [.refusal])
        XCTAssertEqual(later.first?.message, "That request carried no question.")
    }

    /// Held, capped, and newest first. Five is enough to see what happened and
    /// few enough that a popover does not become a log.
    func testOnlyTheFiveMostRecentRefusalsAreHeldAndTheNewestLeads() {
        let notices = HostNotices()
        for index in 1...8 {
            _ = notices.rows(refusals: ["refusal \(index)"], suppressed: [])
        }

        let rows = notices.rows(refusals: [], suppressed: [])
        XCTAssertEqual(rows.count, HostNotices.maximumRefusals)
        XCTAssertEqual(rows.first?.message, "refusal 8")
        XCTAssertEqual(rows.last?.message, "refusal 4")
    }

    /// The same refusal twice is one thing that did not happen, not two.
    func testARepeatedRefusalIsHeldOnce() {
        let notices = HostNotices()
        _ = notices.rows(refusals: ["same"], suppressed: [])
        let rows = notices.rows(refusals: ["same"], suppressed: [])

        XCTAssertEqual(rows.count, 1)
    }

    /// Two runs suppressed for one reason is one fact about this Mac.
    func testARepeatedSuppressionIsReportedOnce() {
        let rows = HostNotices().rows(refusals: [], suppressed: [notPaired, notPaired])
        XCTAssertEqual(rows.count, 1)
    }

    func testRefusalsLeadAndSuppressionsFollow() {
        let notices = HostNotices()
        let rows = notices.rows(refusals: ["refused"], suppressed: [notPaired])

        XCTAssertEqual(rows.map(\.kind), [.refusal, .suppressed])
    }

    // MARK: - A4/A5: the delivery channel

    private let rejected = "The fleet rejected this Mac's credential."

    /// The other half of the reporter's answer. `progressReportsSuppressed` is
    /// what was never sent; `progressReportErrors` is what went out and came back
    /// badly, and it was computed on every tick and read by nothing.
    func testADeliveryErrorReachesTheListAsItsOwnKind() {
        let rows = HostNotices().rows(refusals: [], deliveryErrors: [rejected], suppressed: [])

        XCTAssertEqual(rows.map(\.kind), [.delivery])
        XCTAssertEqual(rows.first?.message, rejected)
    }

    /// An event, like a refusal — not a standing condition. A report that was
    /// rejected once will not be rejected again to remind you.
    func testADeliveryErrorOutlivesTheTickItHappenedOn() {
        let notices = HostNotices()
        _ = notices.rows(refusals: [], deliveryErrors: [rejected], suppressed: [])

        let later = notices.rows(refusals: [], suppressed: [])
        XCTAssertEqual(later.map(\.kind), [.delivery])
        XCTAssertEqual(later.first?.message, rejected)
    }

    func testARepeatedDeliveryErrorIsHeldOnce() {
        let notices = HostNotices()
        _ = notices.rows(refusals: [], deliveryErrors: [rejected], suppressed: [])
        let rows = notices.rows(refusals: [], deliveryErrors: [rejected], suppressed: [])

        XCTAssertEqual(rows.count, 1)
    }

    /// Events before standing conditions, which is the grouping the mock's note
    /// draws: a refusal and a rejected report happened, a suppression simply is.
    func testEventsLeadAndTheStandingConditionFollows() {
        let rows = HostNotices().rows(
            refusals: ["refused"], deliveryErrors: [rejected], suppressed: [notPaired]
        )

        XCTAssertEqual(rows.map(\.kind), [.refusal, .delivery, .suppressed])
    }

    /// Five is the budget for the LIST, not five per channel. Two channels
    /// holding five apiece would make the popover the log the cap exists to
    /// prevent.
    func testTheHeldCapIsSharedAcrossBothEventChannels() {
        let notices = HostNotices()
        for index in 1...4 {
            _ = notices.rows(refusals: ["refusal \(index)"], suppressed: [])
        }
        for index in 1...4 {
            _ = notices.rows(refusals: [], deliveryErrors: ["error \(index)"], suppressed: [])
        }

        let rows = notices.rows(refusals: [], suppressed: [])
        XCTAssertEqual(rows.count, HostNotices.maximumRefusals)
        XCTAssertEqual(
            rows.filter { $0.kind == .delivery }.count, 4,
            "the newest events survive; the oldest refusals are dropped first"
        )
    }

    /// Ids must not collide across the channels — they are the list's identity
    /// in a `ForEach`, and two rows sharing one is a rendering bug.
    func testIdsAreUniqueAcrossEveryChannel() {
        let rows = HostNotices().rows(
            refusals: ["a", "b"], deliveryErrors: ["c"], suppressed: [notPaired, "other"]
        )

        XCTAssertEqual(Set(rows.map(\.id)).count, rows.count)
    }

    /// A delivery failure is a warning: something a person expected to happen did
    /// not. A suppression stays neutral beside it.
    func testADeliveryErrorReadsAsAWarningAndASuppressionDoesNot() {
        let model = PopoverModel.make(
            from: StatusLoad(
                snapshot: StatusSnapshot(
                    updatedAt: 1_754_000_000_000,
                    attention: [
                        StatusSnapshot.Attention(id: "d", kind: .delivery, message: rejected),
                        StatusSnapshot.Attention(id: "s", kind: .suppressed, message: notPaired),
                    ]
                ),
                outcome: .loaded
            ),
            now: Date(timeIntervalSince1970: 1_754_000_000)
        )

        XCTAssertEqual(model.attention.map(\.chipTitle), ["Failed", "Not sent"])
        XCTAssertEqual(model.attention.map(\.isWarning), [true, false])
        XCTAssertEqual(model.attention.first?.detail, rejected)
    }

    // MARK: - A9

    /// The reason `Kind` needed a lenient decoder before it could grow a case.
    ///
    /// `attention` is decoded with `decodeIfPresent([Attention].self)`, and a
    /// throw inside that propagates — `StatusReader` then degrades the **whole**
    /// snapshot to `.empty`. One unknown row would blank the budgets, the fleet
    /// and the runs, which is the shipped failure `DOS-ios-shell` found in
    /// `KeyStorageState`.
    func testAnUnknownAttentionKindCostsTheRowAndNotTheSnapshot() throws {
        let json = """
        {"version":1,"budgets":[{"id":"vercel","provider":"Vercel","spent":1,\
        "limit":25,"period":"Aug"}],\
        "attention":[{"id":"a","kind":"somethingThisBuildHasNeverHeardOf","message":"hello"}]}
        """
        let snapshot = try JSONDecoder().decode(StatusSnapshot.self, from: Data(json.utf8))

        XCTAssertEqual(snapshot.attention.first?.kind, .unrecognised)
        XCTAssertEqual(snapshot.attention.first?.message, "hello")
        XCTAssertEqual(snapshot.budgets.count, 1, "the rest of the snapshot must survive")
    }

    /// And a row this build cannot name is still headed plainly rather than
    /// dropped: somebody was meant to see it.
    func testAnUnrecognisedRowIsStillDrawn() {
        let model = PopoverModel.make(
            from: StatusLoad(
                snapshot: StatusSnapshot(
                    updatedAt: 1_754_000_000_000,
                    attention: [StatusSnapshot.Attention(
                        id: "a", kind: .unrecognised, message: "hello"
                    )]
                ),
                outcome: .loaded
            ),
            now: Date(timeIntervalSince1970: 1_754_000_000)
        )

        XCTAssertEqual(model.attention.map(\.title), ["Something needs attention"])
        XCTAssertEqual(model.attention.first?.detail, "hello")
    }

    // MARK: - The popover

    /// A suppression is **not** a warning. Nothing went wrong, the runs carry on
    /// here, and alarming somebody about a Mac that simply is not paired trains
    /// them to ignore the dot.
    func testASuppressionReadsAsNeutralAndARefusalAsAWarning() {
        let model = PopoverModel.make(
            from: StatusLoad(
                snapshot: StatusSnapshot(
                    updatedAt: 1_754_000_000_000,
                    attention: [
                        StatusSnapshot.Attention(id: "r", kind: .refusal, message: "refused"),
                        StatusSnapshot.Attention(id: "s", kind: .suppressed, message: notPaired),
                    ]
                ),
                outcome: .loaded
            ),
            now: Date(timeIntervalSince1970: 1_754_000_000)
        )

        XCTAssertEqual(model.attention.map(\.chipTitle), ["Refused", "Not sent"])
        XCTAssertEqual(model.attention.map(\.isWarning), [true, false])
        XCTAssertEqual(
            model.attention.map(\.title),
            ["A request was refused", "Progress is not reaching your other devices"]
        )
    }

    /// The menu bar's dot and this list are the same fact. A dot with nothing
    /// behind it is what the product had before.
    func testTheDotAndTheListAgree() {
        let snapshot = StatusSnapshot(attention: [
            StatusSnapshot.Attention(id: "r", kind: .refusal, message: "refused"),
        ])
        XCTAssertTrue(snapshot.needsAttention)
        XCTAssertEqual(MenuBarState.resolve(snapshot), .attention)
    }
}

/// The publish path, through the real host.
final class HostNoticePublishTests: XCTestCase {

    private var root: URL!
    private var paths: ShellPaths!
    private let now = Date(timeIntervalSince1970: 1_754_000_000)

    override func setUpWithError() throws {
        root = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("dossier-notices-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        paths = ShellPaths(root: root)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    /// A8 end to end: a refused intent reaches `status.json`, which is the file
    /// the shell reads. Before this, `TickReport.refusals` was computed on every
    /// tick and read by nobody.
    func testARefusedIntentReachesTheStatusFile() throws {
        let host = RunHost.budgeted(
            engine: RunEngine(
                journal: RunJournal(paths: RunStorePaths(shell: paths)),
                writer: StatusWriter(paths: paths, now: { self.now }),
                inbox: IntentInbox(paths: paths),
                clock: { self.now },
                jitter: { _ in 0 },
                zoneOffset: 0
            ),
            store: BudgetLimitStore(paths: paths),
            inbox: IntentInbox(paths: paths),
            clock: { self.now },
            machine: { .unknown },
            progress: nil
        )

        // A start with no question — the shape a stale or hand-written intent
        // takes, and the one the composer's validation makes rare.
        try IntentWriter(paths: paths, now: { self.now }).record(.startResearch, payload: [:])
        _ = host.tick(now: now)

        let snapshot = try JSONDecoder().decode(
            StatusSnapshot.self, from: Data(contentsOf: paths.statusFile)
        )
        XCTAssertEqual(snapshot.attention.map(\.kind), [.refusal])
        XCTAssertTrue(
            try XCTUnwrap(snapshot.attention.first).message.contains("nothing was charged")
        )
        XCTAssertTrue(snapshot.needsAttention)
    }
}
