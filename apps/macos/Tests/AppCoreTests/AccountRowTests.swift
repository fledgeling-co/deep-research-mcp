import XCTest
import DossierKit
@testable import AppCore

/// The Settings account row, over every state including the one the model does
/// not have.
///
/// `DOS-fleet-account-link` §8 left the Mac saying "keys, budgets and device
/// names sync to **your account**" — a claim about a fleet that may have no
/// account — and decided the three states it could be in. This suite covers
/// those three plus the fourth the Mac is actually in most often: nothing has
/// told it yet.
final class AccountRowTests: XCTestCase {

    // MARK: - A1: every case says something, and none of them says nothing

    func testEveryKnownStateHasAChipAndASentence() {
        for state in FleetLinkState.allCases {
            let model = AccountRowModel.resolve(state)
            XCTAssertFalse(model.title.isEmpty, "no chip for \(state)")
            XCTAssertFalse(model.detail.isEmpty, "no sentence for \(state)")
            XCTAssertFalse(model.isUnreported, "\(state) is a report")
        }
    }

    func testTheSentenceIsTheContractSentenceAndNotASecondCopy() {
        // `accountDetail` is pinned to the TypeScript side by
        // `fleet-link.fixtures.json`. Re-writing it here would give the Mac and
        // the web page two descriptions of one fleet.
        for state in FleetLinkState.allCases {
            XCTAssertEqual(AccountRowModel.resolve(state).detail, state.accountDetail)
        }
    }

    func testTheChipDistinguishesAllThreeStates() {
        let titles = FleetLinkState.allCases.map { AccountRowModel.resolve($0).title }
        XCTAssertEqual(Set(titles).count, FleetLinkState.allCases.count, "two states share a chip")
    }

    // MARK: - D2: not knowing is its own state

    func testAnUnreportedFleetIsNotClaimedToBeUnattached() {
        let model = AccountRowModel.resolve(nil)
        XCTAssertTrue(model.isUnreported)
        XCTAssertEqual(model.detail, AccountRowModel.unreportedDetail)
        XCTAssertNotEqual(
            model.detail,
            FleetLinkState.unlinked.accountDetail,
            "a Mac that has not been told is not evidence the fleet has no account"
        )
        XCTAssertFalse(
            model.detail.contains("are not attached"),
            "the unreported sentence asserts the unlinked claim"
        )
    }

    func testAnUnreportedFleetOffersNoAttachControl() {
        // A button here asks somebody to fix a state nobody has established.
        XCTAssertFalse(AccountRowModel.resolve(nil).offersAttach)
    }

    // MARK: - A2: only `unlinked` offers a control

    func testOnlyAnUnlinkedFleetOffersAttach() {
        for state in FleetLinkState.allCases {
            XCTAssertEqual(
                AccountRowModel.resolve(state).offersAttach,
                state == .unlinked,
                "attach offered for \(state)"
            )
        }
    }

    /// The reason `ownedElsewhere` offers nothing, stated as a test rather than
    /// only as a comment: pressing again could only produce the same refusal,
    /// and a control that invites a retry which cannot succeed is worse than
    /// none.
    func testAFleetHeldElsewhereOffersNothingAndSaysWhy() {
        let model = AccountRowModel.resolve(.ownedElsewhere)
        XCTAssertFalse(model.offersAttach)
        XCTAssertEqual(model.detail, fleetLinkTakenNote)
        XCTAssertFalse(
            model.detail.contains("account id"),
            "the refusal must not put another user's account id on this screen"
        )
    }

    // MARK: - The snapshot carries it

    func testTheSnapshotDefaultsToUnreportedRatherThanUnlinked() {
        XCTAssertNil(StatusSnapshot().account)
        XCTAssertTrue(AccountRowModel.resolve(StatusSnapshot().account).isUnreported)
    }

    func testAReportedStateSurvivesTheSnapshotRoundTrip() throws {
        let snapshot = StatusSnapshot(account: .linked)
        let decoded = try JSONDecoder().decode(
            StatusSnapshot.self, from: try JSONEncoder().encode(snapshot)
        )
        XCTAssertEqual(decoded.account, .linked)
        XCTAssertEqual(AccountRowModel.resolve(decoded.account).title, "Attached")
    }
}
