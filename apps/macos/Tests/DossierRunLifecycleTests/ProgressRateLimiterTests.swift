import XCTest
@testable import DossierRunLifecycle

/// The ceiling, asserted in microseconds rather than over a real minute.
final class ProgressRateLimiterTests: XCTestCase {

    private let t0 = Date(timeIntervalSince1970: 1_700_000_000)

    func testTheCeilingIsTheRoutesOwnNumber() {
        // If `runs.controller.ts` ever raises or lowers its @Throttle, this is
        // the line that has to move with it.
        XCTAssertEqual(ProgressRateLimiter.routeCeilingPerMinute, 240)
    }

    func testReportsAreRefusedOnceTheWindowIsFull() {
        let limiter = ProgressRateLimiter(ceiling: 3, window: 60)

        XCTAssertTrue(limiter.permit(now: t0))
        XCTAssertTrue(limiter.permit(now: t0.addingTimeInterval(1)))
        XCTAssertTrue(limiter.permit(now: t0.addingTimeInterval(2)))
        XCTAssertFalse(limiter.permit(now: t0.addingTimeInterval(3)))
        XCTAssertEqual(limiter.remaining(now: t0.addingTimeInterval(3)), 0)
    }

    func testTheWindowSlidesRatherThanResetting() {
        let limiter = ProgressRateLimiter(ceiling: 2, window: 60)
        XCTAssertTrue(limiter.permit(now: t0))
        XCTAssertTrue(limiter.permit(now: t0.addingTimeInterval(30)))
        XCTAssertFalse(limiter.permit(now: t0.addingTimeInterval(31)))

        // The first send ages out at t0+60 and only that slot comes back — a
        // fixed bucket would have handed back both.
        XCTAssertTrue(limiter.permit(now: t0.addingTimeInterval(61)))
        XCTAssertFalse(limiter.permit(now: t0.addingTimeInterval(62)))
        XCTAssertTrue(limiter.permit(now: t0.addingTimeInterval(91)))
    }

    func testARefusedReportConsumesNothing() {
        // A refusal that recorded a send would make the window recover a minute
        // after the last ATTEMPT rather than the last success, so a busy Mac
        // would never send again.
        let limiter = ProgressRateLimiter(ceiling: 1, window: 60)
        XCTAssertTrue(limiter.permit(now: t0))

        for offset in 1...10 {
            XCTAssertFalse(limiter.permit(now: t0.addingTimeInterval(Double(offset))))
        }
        XCTAssertTrue(limiter.permit(now: t0.addingTimeInterval(61)))
    }

    func testAClockThatWentBackwardsDoesNotStrandTheWindow() {
        // A Mac that woke from sleep with a corrected clock must not be refused
        // for a full window because every recorded send is in its future.
        let limiter = ProgressRateLimiter(ceiling: 1, window: 60)
        XCTAssertTrue(limiter.permit(now: t0.addingTimeInterval(600)))
        XCTAssertTrue(limiter.permit(now: t0))
    }

    func testTwelvePostsAMinutePerRunFitsTwentyRuns() {
        // The arithmetic the spec's §3 rests on, made a fact: at the tick's own
        // cadence, twenty concurrent runs sit exactly on the ceiling.
        let limiter = ProgressRateLimiter()
        var sent = 0
        for tick in 0..<12 {
            let now = t0.addingTimeInterval(Double(tick) * 5)
            for _ in 0..<20 where limiter.permit(now: now) { sent += 1 }
        }
        XCTAssertEqual(sent, ProgressRateLimiter.routeCeilingPerMinute)
        XCTAssertFalse(limiter.permit(now: t0.addingTimeInterval(56)))
    }
}
