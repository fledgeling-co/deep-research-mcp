import XCTest
import AppCore
import DossierKit
@testable import DossierRunLifecycle

/// The suite `RunJournal.swift` has cited since `DOS-run-title-summary` and
/// which, until `DOS-journal-refusal`, did not exist.
///
/// ## Why every test here goes through JSON
///
/// A stored property that a hand-written `init(from:)` does not read is silently
/// always `nil`. Swift supplies the implicit value, so the type compiles, the
/// event parses, the run replays, and the payload is simply gone. There is no
/// error anywhere on that path.
///
/// That failure is **invisible to any test that builds the event in memory**.
/// `RunRefusalProjectionTests.testTheRefusalSurvivesReplay` is named for exactly
/// the property this suite exists to protect, and it passed for the whole time
/// `refusal` was being dropped, because it hands `[RunEvent]` straight to
/// `RunRecord.replay` and never encodes anything. It tests that a projection
/// copies a field between two in-memory structs, which was never in doubt.
///
/// So: encode, decode, and assert the **payload**, never merely the case.
final class RunEventCodingTests: XCTestCase {

    private let aRefusal = RunRefusal(
        headline: "This run would exceed the OpenAI budget",
        detail: "Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.",
        providerId: "openai",
        providerLabel: "OpenAI",
        resetLabel: "1 Sep"
    )

    private let aMeta = RunEvent.RunMeta(
        title: "Vector DB memory claims",
        question: "Which vector DBs claim 10M vectors in memory?",
        runnerLine: "panel · gemini max + 4 free CLIs",
        targetName: "This Mac",
        originDeviceId: "device_1",
        estimateLowCents: 300,
        estimateHighCents: 700,
        tier: "max"
    )

    private func roundTrip(_ event: RunEvent) throws -> RunEvent {
        let data = try JSONEncoder().encode(event)
        return try JSONDecoder().decode(RunEvent.self, from: data)
    }

    // MARK: - A1 — the defect this item exists for

    func testARefusalSurvivesTheJournalRoundTrip() throws {
        // The reproduction, inverted. Before the fix this event encoded with
        // `headline` present in the JSON and decoded with `refusal == nil`.
        let event = RunEvent(
            seq: 3, at: 3_000, kind: .memberFailed, memberId: "vercelAISDK",
            detail: "refused", failure: FailureClass.permanent.rawValue,
            refusal: aRefusal
        )

        let decoded = try roundTrip(event)

        // Field by field as well as whole-value: a single `==` on an Optional
        // that is nil on both sides is the assertion that passes vacuously, and
        // vacuous assertions are how this field was lost.
        let refusal = try XCTUnwrap(decoded.refusal, "the refusal must survive encoding")
        XCTAssertEqual(refusal.headline, aRefusal.headline)
        XCTAssertEqual(refusal.detail, aRefusal.detail)
        XCTAssertEqual(refusal.providerId, aRefusal.providerId)
        XCTAssertEqual(refusal.providerLabel, aRefusal.providerLabel)
        XCTAssertEqual(refusal.resetLabel, aRefusal.resetLabel)
        XCTAssertEqual(decoded.refusal, aRefusal)
    }

    func testTheRefusalIsActuallyWrittenToTheJSON() throws {
        // The encoder was never the defect — proving that is what localises the
        // bug to the read side and keeps the fix to one line.
        let event = RunEvent(
            seq: 1, at: 1_000, kind: .memberFailed, detail: "refused", refusal: aRefusal
        )
        let json = try XCTUnwrap(
            JSONSerialization.jsonObject(with: try JSONEncoder().encode(event)) as? [String: Any]
        )
        let refusal = try XCTUnwrap(json["refusal"] as? [String: Any])
        XCTAssertEqual(refusal["headline"] as? String, aRefusal.headline)
    }

    // MARK: - A2 — one round trip per payload-carrying case

    func testCreatedCarriesItsMetaThroughTheRoundTrip() throws {
        let decoded = try roundTrip(
            RunEvent(seq: 1, at: 1_000, kind: .created, detail: "run created — 1 member", meta: aMeta)
        )

        let meta = try XCTUnwrap(decoded.meta)
        XCTAssertEqual(meta.title, aMeta.title)
        XCTAssertEqual(meta.question, aMeta.question)
        XCTAssertEqual(meta.runnerLine, aMeta.runnerLine)
        XCTAssertEqual(meta.targetName, aMeta.targetName)
        XCTAssertEqual(meta.originDeviceId, aMeta.originDeviceId)
        XCTAssertEqual(meta.estimateLowCents, aMeta.estimateLowCents)
        XCTAssertEqual(meta.estimateHighCents, aMeta.estimateHighCents)
        // `tier` is the Optional inside the Optional — the shape most likely to
        // be dropped next, and the one `DOS-run-title-summary` documented.
        XCTAssertEqual(meta.tier, "max")
    }

    func testSpendCommittedCarriesItsCentsThroughTheRoundTrip() throws {
        let decoded = try roundTrip(
            RunEvent(seq: 2, at: 2_000, kind: .spendCommitted, memberId: "m1",
                     detail: "committed", cents: 700)
        )

        XCTAssertEqual(decoded.kind, .spendCommitted)
        XCTAssertEqual(decoded.cents, 700)
    }

    func testMemberFailedCarriesItsFailureAndRefusalThroughTheRoundTrip() throws {
        let decoded = try roundTrip(
            RunEvent(seq: 3, at: 3_000, kind: .memberFailed, memberId: "m1",
                     detail: "refused", failure: FailureClass.permanent.rawValue,
                     refusal: aRefusal)
        )

        XCTAssertEqual(decoded.failure, FailureClass.permanent.rawValue)
        XCTAssertEqual(decoded.refusal, aRefusal)
    }

    func testMemberRetryingCarriesItsAttemptAndResumeAtThroughTheRoundTrip() throws {
        let decoded = try roundTrip(
            RunEvent(seq: 4, at: 4_000, kind: .memberRetrying, memberId: "m1",
                     detail: "retrying", attempt: 2, resumeAt: 4_500)
        )

        XCTAssertEqual(decoded.attempt, 2)
        XCTAssertEqual(decoded.resumeAt, 4_500)
    }

    func testTitleGeneratedCarriesItsPairThroughTheRoundTrip() throws {
        let decoded = try roundTrip(
            RunEvent(seq: 5, at: 5_000, kind: .titleGenerated, detail: "titled",
                     generated: RunEvent.GeneratedPair(title: "A title", summary: "A summary."))
        )

        XCTAssertEqual(decoded.generated?.title, "A title")
        XCTAssertEqual(decoded.generated?.summary, "A summary.")
    }

    // MARK: - A3/A4 — the tolerances that must NOT change

    func testAJournalWithNoRefusalKeyStillDecodes() throws {
        // Every journal written before the field existed. The fix adds a
        // `decodeIfPresent`, so absence stays absence rather than becoming a
        // throw — a run whose history cannot be read is a run to be abandoned.
        let json = #"{"seq":3,"at":3000,"kind":"memberFailed","detail":"failed","failure":"permanent"}"#

        let decoded = try JSONDecoder().decode(RunEvent.self, from: Data(json.utf8))

        XCTAssertNil(decoded.refusal)
        XCTAssertEqual(decoded.kind, .memberFailed)
    }

    func testAnUnknownKindStillDecodesToMemberProgress() throws {
        // The one tolerance the hand-written decoder actually exists for. Pinned
        // here too, in the suite that owns the decoder, because this is the
        // assertion that would break if someone deleted `init(from:)` in favour
        // of the synthesised conformance without moving the leniency onto `Kind`.
        let json = #"{"seq":1,"at":1000,"kind":"somethingANewerBuildWrote","detail":"x"}"#

        let decoded = try JSONDecoder().decode(RunEvent.self, from: Data(json.utf8))

        XCTAssertEqual(decoded.kind, .memberProgress)
    }

    // MARK: - A5 — the hop the in-memory test skips

    func testARefusalReplaysFromJournalBytes() throws {
        // End to end over the real durable path: encode a journal as the store
        // writes it, replay it from bytes, project it. This is the assertion
        // whose failure a person would have seen as the refusal card vanishing
        // on restart.
        let events = [
            RunEvent(seq: 1, at: 1_000, kind: .created, detail: "run created — 1 member", meta: aMeta),
            RunEvent(seq: 2, at: 2_000, kind: .memberAdded, memberId: "vercelAISDK", detail: "queued"),
            RunEvent(seq: 3, at: 3_000, kind: .memberFailed, memberId: "vercelAISDK",
                     detail: "refused", failure: FailureClass.permanent.rawValue,
                     refusal: aRefusal),
        ]

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        var data = Data()
        for event in events {
            data.append(try encoder.encode(event))
            data.append(0x0A)
        }

        let load = RunJournal.replay(data)
        XCTAssertEqual(load.integrity, .clean)
        XCTAssertEqual(load.events.count, 3)

        let record = RunRecord.replay(id: "run_1", events: load.events, offsetSeconds: 0)
        XCTAssertEqual(record.refusal, aRefusal)
    }

    // MARK: - A6 — the guard that closes the class

    /// Every stored property of `RunEvent` is decoded.
    ///
    /// This is the test the feature is really for. Fixing `refusal` costs one
    /// line; stopping the *next* field from being dropped costs this.
    ///
    /// ## Why it reflects rather than reading the JSON alone
    ///
    /// The obvious guard — assert the encoded key set — does not work, and the
    /// way it fails is the same way the bug happened. The synthesised encoder
    /// uses `encodeIfPresent`, so a newly added `Optional` that nobody thought
    /// to populate in the fixture emits **no key at all**: the key set is
    /// unchanged, both sides decode to `nil`, and the equality assertion passes.
    /// A guard that only watches the JSON is therefore blind to precisely the
    /// case it exists for — a new Optional, which is what `refusal` was.
    ///
    /// `Mirror` sees stored properties whether or not they are `nil`, so the
    /// first assertion below fires on **any** new stored property. That forces
    /// the author to the fixture; populating the fixture then moves the key set,
    /// which the second assertion checks; and the third fails until
    /// `init(from:)` actually reads it.
    ///
    /// Three assertions, one ratchet: a dropped field is now a red test naming
    /// the field, not something a reader has to notice.
    func testEveryStoredPropertyOfARunEventIsDecoded() throws {
        // Maximally populated: every Optional non-nil, so the synthesised
        // encoder (which uses `encodeIfPresent`) emits every key there is.
        let event = RunEvent(
            seq: 7, at: 7_000, kind: .memberFailed, memberId: "vercelAISDK",
            detail: "refused", failure: FailureClass.permanent.rawValue,
            attempt: 2, resumeAt: 7_500, cents: 700,
            refusal: aRefusal,
            meta: aMeta,
            generated: RunEvent.GeneratedPair(title: "A title", summary: "A summary.")
        )

        let expected: Set<String> = [
            "seq", "at", "kind", "memberId", "detail", "failure",
            "attempt", "resumeAt", "cents", "refusal", "meta", "generated",
        ]

        // 1. A stored property was added or removed. Add it to the fixture
        //    above and to `expected`, then make `init(from:)` read it.
        XCTAssertEqual(
            Set(Mirror(reflecting: event).children.compactMap(\.label)),
            expected,
            "RunEvent's stored properties changed — see this test's doc comment"
        )

        let data = try JSONEncoder().encode(event)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])

        // 2. The fixture leaves a property nil, so the encoder omits its key and
        //    assertion 3 could never see it. Populate it above.
        XCTAssertEqual(Set(json.keys), expected, "the fixture does not populate every property")

        // 3. And every one of them survives the trip. This is the assertion that
        //    was failing before the fix, with `refusal: nil` on the decoded side.
        XCTAssertEqual(try JSONDecoder().decode(RunEvent.self, from: data), event)
    }
}
