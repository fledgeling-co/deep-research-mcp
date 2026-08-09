import XCTest
@testable import DossierKit

/// The rule both clients are held to.
///
/// The Mac's suite and the phone's suite each assert their own final URL over
/// the same table; this one asserts the table itself, so a failure here says the
/// rule changed and a failure there says a caller stopped using it.
final class RoutePathTests: XCTestCase {

    func testEveryFixtureEncodesToItsStatedSegment() {
        for fixture in RoutePath.encodingFixtures {
            XCTAssertEqual(
                RoutePath.segment(fixture.raw), fixture.encoded,
                "\(fixture.raw): \(fixture.note)"
            )
        }
    }

    /// The fact the fix turns on, asserted rather than assumed.
    ///
    /// `.urlPathAllowed` is a set for a whole path, and a whole path contains
    /// separators. Reaching for it to encode one segment is the mistake, and it
    /// is invisible until an identifier happens to contain a `/`.
    func testTheSeparatorIsAllowedByFoundationAndNotByThisRule() {
        XCTAssertTrue(
            CharacterSet.urlPathAllowed.contains("/"),
            "the premise changed: Foundation no longer permits / in a path"
        )
        XCTAssertFalse(RoutePath.segment("a/b").contains("/"))
    }

    /// Escaped once, never twice. A doubly-escaped separator is not a fixed
    /// route — it is a different broken one, and it reads as correct in every
    /// test that only checks the segment does not traverse.
    func testASeparatorIsEscapedOnceRatherThanTwice() {
        XCTAssertEqual(RoutePath.segment("a/b"), "a%2Fb")
        XCTAssertFalse(RoutePath.segment("a/b").contains("%252F"))
        // And an id that already looks escaped is data, not an instruction: its
        // percent is itself escaped, so it round-trips to the id that was asked
        // for rather than to the one it spells.
        XCTAssertEqual(RoutePath.segment("a%2Fb"), "a%252Fb")
    }

    func testAnOrdinaryIdentifierSurvivesUnchanged() {
        for id in ["run-1", "run_1", "01JQ8XKZ", "a.b~c"] {
            XCTAssertEqual(RoutePath.segment(id), id)
        }
    }

    /// The table is a pin, so it has to be worth pinning: a row that encodes to
    /// itself proves nothing about escaping, and a table of only such rows would
    /// pass while the rule did nothing at all.
    func testTheTableContainsRowsThatActuallyChange() {
        let changed = RoutePath.encodingFixtures.filter { $0.raw != $0.encoded }
        XCTAssertGreaterThanOrEqual(changed.count, 4)
        XCTAssertTrue(
            RoutePath.encodingFixtures.contains { $0.raw == $0.encoded },
            "no negative control: a rule that escaped everything would pass"
        )
    }
}
