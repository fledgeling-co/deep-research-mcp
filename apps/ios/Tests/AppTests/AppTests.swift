import XCTest
import DossierKit
@testable import Dossier

/// A URL handed to the app by the system is untrusted input: anything on the
/// device can send one, and the widgets are the surfaces that produce them.
@MainActor
final class DeepLinkRouterTests: XCTestCase {

    func testEveryWidgetSurfacesLinkRoutes() {
        let router = DeepLinkRouter()
        let cases: [(DeepLink, String)] = [
            (.run(id: "r1"), "Open run r1"),
            (.budget(provider: "gemini"), "Open the gemini budget"),
            (.report(id: "rep1"), "Open report rep1"),
            (.fleet, "Open the fleet"),
            (.newRun, "Start a research run"),
        ]
        for (link, expected) in cases {
            router.open(link.url)
            XCTAssertEqual(router.destination, link)
            XCTAssertEqual(router.summary, expected)
        }
    }

    func testAnUnrecognisedLinkIsIgnoredRatherThanGuessedAt() {
        let router = DeepLinkRouter()
        router.open(URL(string: "dossier://elsewhere/r1")!)
        XCTAssertNil(router.destination)
        XCTAssertNotNil(router.rejected)

        router.open(URL(string: "https://dossier.fledgeling.app/run/r1")!)
        XCTAssertNil(router.destination)
    }

    func testARejectionIsClearedByThenextGoodLink() {
        let router = DeepLinkRouter()
        router.open(URL(string: "dossier://elsewhere")!)
        XCTAssertNotNil(router.rejected)
        router.open(DeepLink.fleet.url)
        XCTAssertNil(router.rejected)
        XCTAssertEqual(router.destination, .fleet)
    }
}

/// The engine reaches the phone. If this fails, the phone is not running the
/// same timeline code the Mac is, whatever the two look like.
final class SharedEngineOnDeviceTests: XCTestCase {

    func testThePhoneReducesThroughTheSameEngineTheMacDoes() {
        let epoch = Date(timeIntervalSince1970: 1_770_000_000)
        let snapshot = WidgetSnapshot(
            updatedAtMillis: Int(epoch.addingTimeInterval(-2).timeIntervalSince1970 * 1000),
            machineName: "Studio Mac",
            runs: [WidgetSnapshot.Run(
                id: "r1", title: "Vector DB memory claims, vendor by vendor",
                runner: "panel of 5",
                startedAtMillis: Int(epoch.addingTimeInterval(-724).timeIntervalSince1970 * 1000),
                state: .running, costLowUsd: 3, costHighUsd: 7,
                running: 2, done: 2, retrying: 1
            )]
        )

        XCTAssertEqual(
            WidgetEntries.paper(snapshot, family: .small, at: epoch).run?.progress.clock, "12:04"
        )
        XCTAssertEqual(
            WidgetEntries.accessory(snapshot, family: .inline, at: epoch).inlineText,
            "◈ 2 running · 12:04"
        )
        XCTAssertNil(
            WidgetEntries.activity(snapshot, presentation: .islandCompact, at: epoch)?.title,
            "compact drops the title on the phone too"
        )
    }

    /// The Activity payload the phone actually sends.
    func testTheActivityStateCarriesABandAndNoPercentage() {
        let epoch = Date(timeIntervalSince1970: 1_770_000_000)
        let snapshot = WidgetSnapshot(
            updatedAtMillis: Int(epoch.addingTimeInterval(-2).timeIntervalSince1970 * 1000),
            machineName: "Studio Mac",
            runs: [WidgetSnapshot.Run(
                id: "r1", title: "Vector DB memory claims", runner: "panel of 5",
                startedAtMillis: Int(epoch.addingTimeInterval(-724).timeIntervalSince1970 * 1000),
                state: .running, costLowUsd: 3, costHighUsd: 7,
                running: 2, done: 2, retrying: 1
            )]
        )
        guard let state = DossierActivityState.from(snapshot, at: epoch) else {
            return XCTFail("a live run must produce an Activity state")
        }
        XCTAssertTrue(state.isLive)
        XCTAssertEqual(state.progress.clock, "12:04")
        XCTAssertEqual(state.costLine, "~$3–7 estimated · panel of 5")
        XCTAssertFalse(state.costLine?.contains("%") ?? false)
        XCTAssertEqual(state.eyebrow, "Dossier · running on Studio Mac")
        XCTAssertEqual(state.dot, .live)
    }

    /// It must survive the round trip ActivityKit puts it through.
    func testTheActivityStateEncodesAndDecodes() throws {
        let state = DossierActivityState(
            runId: "r1", title: "t", machine: "Studio Mac", elapsed: 724,
            startedAt: Date(timeIntervalSince1970: 1_769_999_276),
            running: 2, done: 2, retrying: 1,
            costLine: "~$3–7 estimated · panel of 5", terminalNote: nil, isLive: true
        )
        let data = try JSONEncoder().encode(state)
        XCTAssertEqual(try JSONDecoder().decode(DossierActivityState.self, from: data), state)
    }
}
