import XCTest
@testable import DossierKit

/// The Swift half of the label producer, pinned to TypeScript by fixture.
///
/// `LedgerTests` already covers `fromQuestion` and `upgrade`. What is covered
/// here is the part that decides whether a row ever stops saying "pending", and
/// the part that is the only route to `.generated` — the one provenance a bug
/// could use to put a fabricated sentence on a spend register.
///
/// Every expectation is read from `packages/contract/src/label.fixtures.json`,
/// the same file `label.test.ts` reads, so a copy edit on either side fails the
/// other side's suite rather than drifting silently.
final class LabelResolutionTests: XCTestCase {

    private struct LabelJSON: Decodable {
        let title: String
        let summary: String
        let provenance: String

        var asLabel: RunLabel {
            RunLabel(
                title: title,
                summary: summary,
                provenance: LabelProvenance(rawValue: provenance) ?? .provisional
            )
        }
    }

    private struct ResolutionCase: Decodable {
        let name: String
        let current: LabelJSON
        let reason: String
        let expected: LabelJSON
    }

    private struct GeneratedCase: Decodable {
        let name: String
        let current: LabelJSON
        let title: String
        let summary: String
        let expected: LabelJSON
    }

    private struct Limits: Decodable {
        let titleLimit: Int
        let summaryLimit: Int
    }

    private struct Fixtures: Decodable {
        let summaries: [String: String]
        let provisionalSummary: String
        let resolution: [ResolutionCase]
        let generated: [GeneratedCase]
        let limits: Limits
    }

    /// Located from `#filePath`, for the same reason `LedgerTests` does: the
    /// file belongs to `packages/contract` and copying it here would create the
    /// second copy this whole approach exists to prevent.
    private static func loadFixtures() throws -> Fixtures {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let data = try Data(
            contentsOf: repoRoot.appendingPathComponent("packages/contract/src/label.fixtures.json")
        )
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately: if the file cannot be read, every parity test
        // below throws and the failure reads as many broken rules rather than
        // one missing path.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.resolution.isEmpty)
        XCTAssertFalse(fixtures.generated.isEmpty)
    }

    // MARK: - The sentences

    func testEveryReasonMatchesTheContract() throws {
        let fixtures = try Self.loadFixtures()
        for reason in LabelUnavailableReason.allCases {
            XCTAssertEqual(
                reason.summary,
                fixtures.summaries[reason.rawValue],
                "\(reason.rawValue) has drifted from the TypeScript constant"
            )
        }
        XCTAssertEqual(RunLabelText.provisionalSummary, fixtures.provisionalSummary)
    }

    func testTheThreeSentencesAreDistinct() {
        // Distinct is the whole point: three reasons collapsing onto one
        // sentence is the lie-by-implication this feature exists to avoid.
        let sentences = Set(LabelUnavailableReason.allCases.map(\.summary))
        XCTAssertEqual(sentences.count, LabelUnavailableReason.allCases.count)
        for sentence in sentences {
            XCTAssertFalse(sentence.trimmingCharacters(in: .whitespaces).isEmpty)
        }
    }

    // MARK: - Resolution

    func testResolutionMatchesTheContract() throws {
        let fixtures = try Self.loadFixtures()
        for row in fixtures.resolution {
            let reason = try XCTUnwrap(
                LabelUnavailableReason(rawValue: row.reason),
                "unknown reason \(row.reason) in \(row.name)"
            )
            XCTAssertEqual(
                RunLabelFactory.resolveSettled(row.current.asLabel, reason: reason),
                row.expected.asLabel,
                row.name
            )
        }
    }

    func testResolutionIsTotal() {
        for provenance in LabelProvenance.allCases {
            for reason in LabelUnavailableReason.allCases {
                let current = RunLabel(title: "A title", summary: "A summary", provenance: provenance)
                let out = RunLabelFactory.resolveSettled(current, reason: reason)
                XCTAssertTrue(out.isWellFormed, "\(provenance) x \(reason) produced a blank label")
            }
        }
    }

    func testASettledRunNeverKeepsSayingPending() {
        // The promise `provisional` makes. A settled row still saying a summary
        // is coming is an unlabelled debit in a politer hat.
        for reason in LabelUnavailableReason.allCases {
            let out = RunLabelFactory.resolveSettled(
                RunLabelFactory.fromQuestion("What does X cost?"),
                reason: reason
            )
            XCTAssertEqual(out.provenance, .unavailable)
            XCTAssertNotEqual(out.summary, RunLabelText.provisionalSummary)
        }
    }

    func testNoSummaryIsInventedFromTheQuestion() {
        let question = "Do vector DBs hold 10 million vectors in memory, and at what cost?"
        for reason in LabelUnavailableReason.allCases {
            let out = RunLabelFactory.resolveSettled(
                RunLabelFactory.fromQuestion(question),
                reason: reason
            )
            // The summary states a fact about the absence; it is never a
            // sentence reconstructed from what the person typed.
            XCTAssertEqual(out.summary, reason.summary)
            XCTAssertFalse(out.summary.localizedCaseInsensitiveContains("vector"))
        }
    }

    func testTheTitleSurvivesSoTheRowIsTheSameRow() {
        let before = RunLabelFactory.fromQuestion("Managed Postgres pricing, by workload shape")
        let after = RunLabelFactory.resolveSettled(before, reason: .noReport)
        XCTAssertEqual(after.title, before.title)
    }

    func testResolutionIsIdempotent() {
        let once = RunLabelFactory.resolveSettled(
            RunLabelFactory.fromQuestion("A question"),
            reason: .noReport
        )
        let twice = RunLabelFactory.resolveSettled(once, reason: .generationFailed)
        XCTAssertEqual(twice, once)
    }

    // MARK: - Applying a generated pair

    func testGeneratedPairMatchesTheContract() throws {
        let fixtures = try Self.loadFixtures()
        for row in fixtures.generated {
            XCTAssertEqual(
                RunLabelFactory.applyGeneratedPair(
                    row.current.asLabel,
                    title: row.title,
                    summary: row.summary
                ),
                row.expected.asLabel,
                row.name
            )
        }
    }

    func testAnOverLongSummaryIsCutToTheWireLimit() throws {
        let fixtures = try Self.loadFixtures()
        // The defect this guards: the engine's store permits 5,000 characters
        // and the wire permits 600, so a good generated summary would be
        // rejected at commit — a run that worked, recorded as one that failed.
        let long = String(repeating: "word ", count: 2_000)
        let out = RunLabelFactory.applyGeneratedPair(
            RunLabelFactory.fromQuestion("A question"),
            title: "A title",
            summary: long
        )
        XCTAssertEqual(out.provenance, .generated)
        XCTAssertLessThanOrEqual(out.summary.utf16.count, RunLabelText.maxSummary)
        XCTAssertEqual(fixtures.limits.summaryLimit, RunLabelText.maxSummary)
    }

    func testAnOverLongTitleIsCutToTheWireLimit() throws {
        let fixtures = try Self.loadFixtures()
        let long = String(repeating: "word ", count: 2_000)
        let out = RunLabelFactory.applyGeneratedPair(
            RunLabelFactory.fromQuestion("A question"),
            title: long,
            summary: "A summary"
        )
        XCTAssertEqual(out.provenance, .generated)
        XCTAssertLessThanOrEqual(out.title.utf16.count, RunLabelText.maxTitle)
        XCTAssertEqual(fixtures.limits.titleLimit, RunLabelText.maxTitle)
    }

    func testAstralTextStillFitsTheWireLimit() {
        // The bug the TypeScript property test found: cutting at unicode
        // scalars satisfies the scalar limit and still overruns the UTF-16 one
        // by a factor of two, which is what the schema actually measures.
        let astral = String(repeating: "𝕏", count: 500)
        let out = RunLabelFactory.applyGeneratedPair(
            RunLabelFactory.fromQuestion("A question"),
            title: astral,
            summary: astral
        )
        XCTAssertEqual(out.provenance, .generated)
        XCTAssertLessThanOrEqual(out.title.utf16.count, RunLabelText.maxTitle)
        XCTAssertLessThanOrEqual(out.summary.utf16.count, RunLabelText.maxSummary)
    }

    func testABlankPairIsAGenerationFailureNotAGeneratedLabel() {
        let current = RunLabelFactory.fromQuestion("A question")
        for (title, summary) in [("", ""), ("  ", "ok"), ("ok", "\t\n")] {
            let out = RunLabelFactory.applyGeneratedPair(current, title: title, summary: summary)
            XCTAssertEqual(out.provenance, .unavailable)
            XCTAssertEqual(out.summary, RunLabelText.unavailableSummary)
        }
    }

    func testEveryOutputIsRenderable() {
        let current = RunLabelFactory.fromQuestion("A question")
        let nasty = ["", " ", "   ", String(repeating: "𝕏", count: 500),
                     String(repeating: "word ", count: 5_000)]
        for title in nasty {
            for summary in nasty {
                let out = RunLabelFactory.applyGeneratedPair(current, title: title, summary: summary)
                XCTAssertTrue(out.isWellFormed, "blank label from (\(title.count), \(summary.count))")
            }
        }
    }
}
