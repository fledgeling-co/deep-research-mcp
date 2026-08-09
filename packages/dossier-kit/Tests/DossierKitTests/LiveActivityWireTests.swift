import XCTest
@testable import DossierKit

/// The Live Activity wire, decoded by the decoder ActivityKit actually uses.
///
/// `DOS-widgets` built `DossierActivityState` and started its Activity with
/// `pushType: nil`, because the phone was the writer. It is not, in the common
/// case: a run dispatched from a phone to a Mac has to be updated remotely, and
/// a remote update is a JSON blob in `aps.content-state` that ActivityKit hands
/// to a plain `JSONDecoder`.
///
/// Nothing type-checks the server's encoder against this struct. The failure
/// that produces is the worst kind: APNs answers 200, the phone silently drops
/// the update, and the Activity sits on its last frame. So both sides read
/// `packages/contract/src/push.fixtures.json` — the TypeScript suite asserts it
/// is what the encoder produces, and this one asserts it is what this struct
/// decodes.
///
/// **The decoder here is deliberately a bare `JSONDecoder()`.** Configuring one
/// would test a decoder the phone will never use. The default date strategy is
/// `.deferredToDate`, which reads a `Date` from a `Double` counted in seconds
/// from **2001-01-01**, and that is the fact the fixture exists to pin.
final class LiveActivityWireTests: XCTestCase {

    // MARK: - The fixture

    private struct Fixtures: Decodable {
        struct Instant: Decodable {
            let startedAtMillis: Double
            let startedAtUnixSeconds: Double
            let startedAtAppleReferenceSeconds: Double
            let elapsedSeconds: Double
        }
        let instant: Instant
        /// Kept as raw bytes: decoding it HERE with a configured decoder would
        /// be the mistake the suite is about.
        let contentState: RawJSON
        let endContentState: RawJSON
        let updatePayload: Payload
        let endPayload: Payload
        let activity: Activity

        /// The two deadlines and the four terminal notes, which BOTH languages
        /// now decide: the phone ends an Activity it started itself through
        /// `ActivityLifecycle`, and the server ends one remotely.
        struct Activity: Decodable {
            let settledLingerSeconds: Double
            let stallDeadlineSeconds: Double
            let terminalNotes: [String: String]
        }

        struct Payload: Decodable {
            let aps: Aps
            struct Aps: Decodable {
                let timestamp: Double
                let event: String
                let contentState: RawJSON
                let staleDate: Double?
                let dismissalDate: Double?

                enum CodingKeys: String, CodingKey {
                    case timestamp
                    case event
                    case contentState = "content-state"
                    case staleDate = "stale-date"
                    case dismissalDate = "dismissal-date"
                }
            }
        }
    }

    /// A value that keeps the bytes it was decoded from, so the suite can hand
    /// exactly those bytes to the decoder under test.
    private struct RawJSON: Decodable {
        let data: Data
        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            let any = try container.decode(AnyCodable.self)
            self.data = try JSONSerialization.data(withJSONObject: any.value)
        }
    }

    private struct AnyCodable: Decodable {
        let value: Any
        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let dictionary = try? container.decode([String: AnyCodable].self) {
                value = dictionary.mapValues(\.value)
            } else if let array = try? container.decode([AnyCodable].self) {
                value = array.map(\.value)
            } else if let bool = try? container.decode(Bool.self) {
                value = bool
            } else if let number = try? container.decode(Double.self) {
                value = number
            } else if let string = try? container.decode(String.self) {
                value = string
            } else {
                value = NSNull()
            }
        }
    }

    /// Located from `#filePath`, like `BudgetTests`: the file belongs to
    /// `packages/contract` and a copy here is the drift this prevents.
    private static func loadFixtures() throws -> Fixtures {
        let here = URL(fileURLWithPath: #filePath)
        let repoRoot = here
            .deletingLastPathComponent()  // …/Tests/DossierKitTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/packages/dossier-kit
            .deletingLastPathComponent()  // …/packages
            .deletingLastPathComponent()  // repo root
        let url = repoRoot.appendingPathComponent("packages/contract/src/push.fixtures.json")
        return try JSONDecoder().decode(Fixtures.self, from: Data(contentsOf: url))
    }

    func testFixtureFileIsReachable() throws {
        // Asserted on its own: if the file cannot be read, every test below
        // would fail for a reason that has nothing to do with the wire.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.contentState.data.isEmpty)
        XCTAssertEqual(fixtures.updatePayload.aps.event, "update")
    }

    // MARK: - The decode that matters

    func testServerContentStateDecodesWithActivityKitsOwnDecoder() throws {
        let fixtures = try Self.loadFixtures()

        // A BARE decoder. This is the assertion.
        let state = try JSONDecoder().decode(
            DossierActivityState.self, from: fixtures.contentState.data
        )

        XCTAssertEqual(state.runId, "run_7f3a91c2")
        XCTAssertEqual(state.title, "Vector DB memory claims")
        XCTAssertEqual(state.machine, "Studio Mac")
        XCTAssertEqual(state.elapsed, fixtures.instant.elapsedSeconds)
        XCTAssertEqual(state.running, 2)
        XCTAssertEqual(state.done, 3)
        XCTAssertEqual(state.retrying, 1)
        XCTAssertEqual(state.costLine, "~$3–7 estimated · panel of 5")
        XCTAssertNil(state.terminalNote)
        XCTAssertTrue(state.isLive)
    }

    /// The whole point of the fixture, isolated.
    ///
    /// If the server ever sends Unix seconds, this is the only test in either
    /// language that fails — everything else about the payload stays valid and
    /// APNs still answers 200.
    func testStartedAtIsReadAsTheIntendedInstantAndNotAsUnixSeconds() throws {
        let fixtures = try Self.loadFixtures()
        let state = try JSONDecoder().decode(
            DossierActivityState.self, from: fixtures.contentState.data
        )

        let expected = Date(timeIntervalSince1970: fixtures.instant.startedAtMillis / 1000)
        XCTAssertEqual(state.startedAt.timeIntervalSince1970, expected.timeIntervalSince1970,
                       accuracy: 0.001)

        // And the negative control: had the server sent Unix seconds, the
        // decoder would have read this instant instead. Stated as a number so
        // the size of the error is visible rather than implied.
        let ifUnixSecondsWereSent = Date(
            timeIntervalSinceReferenceDate: fixtures.instant.startedAtUnixSeconds
        )
        XCTAssertNotEqual(
            state.startedAt.timeIntervalSince1970,
            ifUnixSecondsWereSent.timeIntervalSince1970,
            accuracy: 0.001
        )
        XCTAssertEqual(
            fixtures.instant.startedAtUnixSeconds - fixtures.instant.startedAtAppleReferenceSeconds,
            978_307_200,
            accuracy: 0.001
        )
    }

    func testTerminalContentStateDecodes() throws {
        let fixtures = try Self.loadFixtures()
        let state = try JSONDecoder().decode(
            DossierActivityState.self, from: fixtures.endContentState.data
        )
        XCTAssertFalse(state.isLive)
        XCTAssertEqual(state.terminalNote, "Report ready")
        XCTAssertEqual(state.dot, .ok)
        XCTAssertEqual(state.eyebrow, "Dossier · stopped")
    }

    /// The end payload's dismissal delay must be the one `ActivityLifecycle`
    /// already decided, or a remotely-ended Activity lingers for a different
    /// time than a locally-ended one for no reason a user could explain.
    func testEndPayloadCarriesTheLifecyclesOwnDismissalDelay() throws {
        let fixtures = try Self.loadFixtures()
        let aps = fixtures.endPayload.aps
        let dismissal = try XCTUnwrap(aps.dismissalDate)
        XCTAssertEqual(dismissal - aps.timestamp, ActivityLifecycle.settledLinger, accuracy: 0.001)
    }

    /// The update payload's staleness window must be the watchdog the reader
    /// already applies, for the same reason.
    func testUpdatePayloadCarriesTheLifecyclesOwnStaleWindow() throws {
        let fixtures = try Self.loadFixtures()
        let aps = fixtures.updatePayload.aps
        let stale = try XCTUnwrap(aps.staleDate)
        XCTAssertEqual(stale - aps.timestamp, ActivityLifecycle.stallDeadline, accuracy: 0.001)
    }

    // MARK: - The reverse direction

    /// A field added to the Swift struct without a server counterpart fails
    /// HERE rather than on a phone.
    ///
    /// Measured against the **terminal** fixture, where every optional is
    /// populated, so the two key sets are exactly equal. Against the live
    /// fixture they are not, and the reason is the next test.
    func testTheStructDeclaresExactlyTheKeysTheServerSends() throws {
        let fixtures = try Self.loadFixtures()
        let state = try JSONDecoder().decode(
            DossierActivityState.self, from: fixtures.endContentState.data
        )

        let encoded = try JSONEncoder().encode(state)
        let mine = try XCTUnwrap(
            JSONSerialization.jsonObject(with: encoded) as? [String: Any]
        )
        let theirs = try XCTUnwrap(
            JSONSerialization.jsonObject(with: fixtures.endContentState.data) as? [String: Any]
        )

        XCTAssertEqual(Set(mine.keys), Set(theirs.keys))
    }

    /// **Swift omits a nil optional; the server sends an explicit null.**
    ///
    /// Found by this suite on the first run, and recorded rather than papered
    /// over, because the instinct — make the server omit nulls to match — is the
    /// wrong fix twice. Decoding is asymmetric on purpose: a synthesised
    /// `init(from:)` uses `decodeIfPresent` for an `Optional`, so *absent* and
    /// *null* both produce nil, while a non-optional key that is absent throws.
    /// An explicit null is therefore strictly safer on the wire and is also the
    /// only form in which another consumer can tell "no cost band" from "this
    /// producer does not know about cost bands".
    ///
    /// What actually has to hold is one direction: **every key Swift requires is
    /// present in the server's payload.** That is what this asserts.
    func testTheServerSendsEveryKeySwiftRequiresAndNullsRatherThanOmits() throws {
        let fixtures = try Self.loadFixtures()
        let live = try XCTUnwrap(
            JSONSerialization.jsonObject(with: fixtures.contentState.data) as? [String: Any]
        )
        let terminal = try XCTUnwrap(
            JSONSerialization.jsonObject(with: fixtures.endContentState.data) as? [String: Any]
        )

        // The terminal fixture populates every field, so its key set is the full
        // set the struct can carry. The live payload must not be missing any of
        // it, however few of them are non-null.
        XCTAssertEqual(Set(live.keys), Set(terminal.keys))
        XCTAssertTrue(live["terminalNote"] is NSNull)

        // Swift's own encoding drops it — asserted, so that if a future Swift
        // changes this behaviour the difference is noticed here rather than
        // becoming a silent change in what the phone puts on the wire.
        let reEncoded = try JSONEncoder().encode(
            try JSONDecoder().decode(DossierActivityState.self, from: fixtures.contentState.data)
        )
        let mine = try XCTUnwrap(
            JSONSerialization.jsonObject(with: reEncoded) as? [String: Any]
        )
        XCTAssertFalse(mine.keys.contains("terminalNote"))
        XCTAssertTrue(Set(mine.keys).isSubset(of: Set(live.keys)))
    }

    /// The safety of that asymmetry, proved rather than assumed: a payload with
    /// the optional key REMOVED entirely still decodes, and to the same value.
    func testAnOmittedOptionalDecodesIdenticallyToAnExplicitNull() throws {
        let fixtures = try Self.loadFixtures()
        var object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: fixtures.contentState.data) as? [String: Any]
        )
        object.removeValue(forKey: "terminalNote")
        let trimmed = try JSONSerialization.data(withJSONObject: object)

        let fromOmitted = try JSONDecoder().decode(DossierActivityState.self, from: trimmed)
        let fromNull = try JSONDecoder().decode(
            DossierActivityState.self, from: fixtures.contentState.data
        )
        XCTAssertEqual(fromOmitted, fromNull)

        // The negative control for that claim: a NON-optional key removed does
        // throw, which is what makes "every required key must be present" a real
        // constraint rather than a hope.
        object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: fixtures.contentState.data) as? [String: Any]
        )
        object.removeValue(forKey: "runId")
        let broken = try JSONSerialization.data(withJSONObject: object)
        XCTAssertThrowsError(
            try JSONDecoder().decode(DossierActivityState.self, from: broken)
        )
    }

    // MARK: - The deadlines and the notes, now decided on both sides

    /// A remote end carries a `dismissal-date` the server computes; a local end
    /// carries a policy this side computes. Two numbers for one behaviour is a
    /// run that lingers fifteen minutes on one path and ActivityKit's four-hour
    /// default on the other — which is the stuck-Activity failure
    /// `ActivityLifecycle` exists to prevent, with system approval.
    func testTheDismissalAndStaleDeadlinesMatchTheServersOwn() throws {
        let fixtures = try Self.loadFixtures()
        XCTAssertEqual(ActivityLifecycle.settledLinger, fixtures.activity.settledLingerSeconds)
        XCTAssertEqual(ActivityLifecycle.stallDeadline, fixtures.activity.stallDeadlineSeconds)
    }

    /// The terminal note is READ, not merely shown: `DossierActivityState.dot`
    /// branches on `terminalNote == "Report ready"` to pick the ok dot over the
    /// warn one. A note reworded on the server is a wrong-coloured dot here with
    /// nothing failing in between, so the wording is pinned rather than matched
    /// by eye.
    func testEveryTerminalNoteMatchesTheSettlementHeadline() throws {
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.activity.terminalNotes.isEmpty)

        for (state, note) in fixtures.activity.terminalNotes {
            let settlement = try XCTUnwrap(
                ActivityLifecycle.Settlement(rawValue: state),
                "the server sends a terminal note for \(state), which is not a Settlement here"
            )
            XCTAssertEqual(settlement.headline, note, "terminal note for \(state)")
        }
    }

    /// And the consequence, asserted directly: the note the server sends for a
    /// finished run is the one that makes the dot green.
    func testTheDoneNoteIsWhatDrivesTheOkDot() throws {
        let fixtures = try Self.loadFixtures()
        let state = try JSONDecoder().decode(
            DossierActivityState.self, from: fixtures.endContentState.data
        )
        XCTAssertEqual(state.terminalNote, fixtures.activity.terminalNotes["done"])
        XCTAssertEqual(state.dot, .ok)
    }
}
