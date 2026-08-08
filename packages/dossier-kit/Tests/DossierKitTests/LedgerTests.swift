import XCTest
@testable import DossierKit

/// The Swift ledger must be the TypeScript ledger.
///
/// The brief's fourth acceptance criterion is that "the same ledger renders
/// consistently on Mac, iOS and web for one account". Consistency claimed in
/// prose is a hope; consistency pinned to `ledger.fixtures.json` — the same file
/// `ledger.test.ts` reads — is a property. Editing either implementation alone
/// fails here.
final class LedgerParityTests: XCTestCase {

    // MARK: - The shared fixture table

    private struct Fixtures: Decodable {
        struct LabelCase: Decodable {
            let name: String
            let question: String
            let provenance: LabelProvenance
            let title: String
            let summary: String
        }
        struct Row: Decodable {
            let name: String
            let kind: LedgerEntryKind
            let at: Int
            let state: String
            let engine: LedgerEngine?
            let panel: LedgerPanel?
            let amountCents: Int
            let metaParts: [String]
            let metaLine: String
            let amount: String
            let amountStyle: String
        }
        struct SummaryCase: Decodable {
            let name: String
            let totalCents: Int
            let runCount: Int
            let text: String
        }
        let zone: String
        let labels: [LabelCase]
        let rows: [Row]
        let summaries: [SummaryCase]
    }

    /// Located from `#filePath`, for the same reason `BudgetTests` does: the
    /// file belongs to `packages/contract` and copying it here would create the
    /// second copy this whole approach exists to prevent.
    private static func loadFixtures() throws -> Fixtures {
        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // …/Tests/DossierKitTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/packages/dossier-kit
            .deletingLastPathComponent()  // …/packages
            .deletingLastPathComponent()  // repo root
        let data = try Data(
            contentsOf: repoRoot.appendingPathComponent("packages/contract/src/ledger.fixtures.json")
        )
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately: if the file cannot be read, every parity test
        // below throws and the failure reads as nine broken rules rather than
        // one missing path.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.rows.isEmpty)
        XCTAssertFalse(fixtures.labels.isEmpty)
        XCTAssertFalse(fixtures.zone.isEmpty)
    }

    // MARK: - The label

    func testLabelsMatchTheContract() throws {
        for row in try Self.loadFixtures().labels {
            let label = RunLabelFactory.fromQuestion(row.question, provenance: row.provenance)
            XCTAssertEqual(label.title, row.title, row.name)
            XCTAssertEqual(label.summary, row.summary, row.name)
            XCTAssertEqual(label.provenance, row.provenance, row.name)
        }
    }

    func testALabelIsNeverBlank() {
        // The property the whole feature rests on. If this can fail, a bare row
        // is reachable and every downstream guarantee is prose.
        let hostile = [
            "", " ", "\n\n\n", "\t", ".", "?", "!", "...", "? ? ?",
            String(repeating: "a", count: 5000),
            String(repeating: "𝔞", count: 500),
            "  .  leading punctuation  ",
        ]
        for question in hostile {
            let label = RunLabelFactory.fromQuestion(question)
            XCTAssertTrue(label.isWellFormed, "blank label for \(question.debugDescription)")
        }
    }

    func testDerivedTitleNeverExceedsTheLimitInCodePoints() {
        let label = RunLabelFactory.fromQuestion(String(repeating: "word ", count: 400))
        XCTAssertLessThanOrEqual(label.title.unicodeScalars.count, RunLabelText.derivedTitleLimit + 1)
    }

    func testAGeneratedLabelIsNeverDowngraded() {
        let generated = RunLabel(title: "Real title", summary: "Real summary.", provenance: .generated)
        let late = RunLabelFactory.fromQuestion("a question")
        XCTAssertEqual(RunLabelFactory.upgrade(generated, with: late), generated)
        XCTAssertEqual(RunLabelFactory.upgrade(late, with: generated), generated)
    }

    func testAQuestionDerivedLabelCannotClaimToBeGenerated() {
        // A title cut out of the user's own question is not one a model wrote,
        // and a row that says `generated` reads as authoritative.
        let label = RunLabelFactory.fromQuestion("a question", provenance: .generated)
        XCTAssertEqual(label.provenance, .provisional)
    }

    // MARK: - The row

    func testRowsMatchTheContract() throws {
        let fixtures = try Self.loadFixtures()
        for row in fixtures.rows {
            let entry: LedgerEntry
            switch row.kind {
            case .run:
                guard let engine = row.engine, let state = LedgerRunState(rawValue: row.state) else {
                    return XCTFail("a run fixture without an engine or a run state: \(row.name)")
                }
                entry = .run(
                    LedgerRunEntry(
                        runId: "dr_8fe3a686",
                        label: RunLabel(title: "A title", summary: "A summary.", provenance: .generated),
                        amountCents: row.amountCents,
                        state: state,
                        at: row.at,
                        engine: engine,
                        panel: row.panel,
                        charges: row.amountCents == 0
                            ? []
                            : [LedgerCharge(provider: "gemini", cents: row.amountCents)]
                    )
                )
            case .creditPurchase:
                guard let state = LedgerPurchaseState(rawValue: row.state) else {
                    return XCTFail("a purchase fixture without a purchase state: \(row.name)")
                }
                entry = .creditPurchase(
                    LedgerPurchaseEntry(
                        purchaseId: "cp_7a21",
                        label: LedgerPurchaseText.label(row.amountCents),
                        amountCents: row.amountCents,
                        state: state,
                        at: row.at
                    )
                )
            }

            XCTAssertEqual(LedgerRow.metaParts(entry, zone: fixtures.zone), row.metaParts, row.name)
            XCTAssertEqual(LedgerRow.metaLine(entry, zone: fixtures.zone), row.metaLine, row.name)
            XCTAssertEqual(LedgerRow.amount(entry), row.amount, row.name)
            XCTAssertEqual(LedgerRow.amountStyle(entry).rawValue, row.amountStyle, row.name)

            // Every fixture round-trips the wire, so a fixture cannot describe a
            // row the contract would not produce.
            let data = try JSONEncoder().encode(entry)
            XCTAssertEqual(try JSONDecoder().decode(LedgerEntry.self, from: data), entry, row.name)
        }
    }

    // MARK: - A credit purchase is a row in this ledger, not a second table

    func testAPurchaseReadsWithTheSameGrammarAsARun() {
        let entry = LedgerEntry.creditPurchase(
            LedgerPurchaseEntry(
                purchaseId: "cp_7a21",
                label: LedgerPurchaseText.label(2_500),
                amountCents: 2_500,
                state: .settled,
                at: 1_786_160_000_000
            )
        )
        XCTAssertEqual(
            LedgerRow.metaParts(entry, zone: "Pacific/Auckland"),
            ["8 Aug 15:33", LedgerPurchaseText.meta]
        )
        XCTAssertEqual(LedgerRow.amount(entry), "+$25.00")
        XCTAssertEqual(LedgerRow.amountStyle(entry), .normal)
        XCTAssertEqual(entry.id, "cp_7a21")
        XCTAssertEqual(entry.kind, .creditPurchase)
    }

    func testAPurchaseCarriesWordsLikeEveryOtherRow() {
        let label = LedgerPurchaseText.label(2_500)
        XCTAssertEqual(label.title, "Credit top-up")
        XCTAssertTrue(label.summary.contains("$25.00 added"))
        XCTAssertTrue(label.isWellFormed)
    }

    func testARowsIdentityDoesNotDependOnKnowingItsKind() {
        let run = LedgerEntry.run(
            LedgerRunEntry(
                runId: "dr_1",
                label: RunLabel(title: "T", summary: "S.", provenance: .generated),
                amountCents: 0, state: .settled, at: 0,
                engine: .freePanel, panel: nil, charges: []
            )
        )
        XCTAssertEqual(run.id, "dr_1")
        XCTAssertEqual(run.kind, .run)
    }

    func testSummariesMatchTheContract() throws {
        for row in try Self.loadFixtures().summaries {
            let summary = LedgerSummary(
                periodLabel: "Aug", longLabel: "August 2026",
                totalCents: row.totalCents, runCount: row.runCount
            )
            XCTAssertEqual(summary.text, row.text, row.name)
        }
    }

    func testTotalsMustAgreeWithTheirParts() {
        let label = RunLabel(title: "A title", summary: "A summary.", provenance: .generated)
        let wrong = LedgerRunEntry(
            runId: "dr_1", label: label, amountCents: 500, state: .settled, at: 0,
            engine: .provider(id: "gemini", tier: .max), panel: nil,
            charges: [LedgerCharge(provider: "gemini", cents: 410)]
        )
        XCTAssertFalse(wrong.totalsAgree)

        let right = LedgerRunEntry(
            runId: "dr_1", label: label, amountCents: 580, state: .settled, at: 0,
            engine: .provider(id: "gemini", tier: .max), panel: .providers(count: 2),
            charges: [
                LedgerCharge(provider: "gemini", cents: 400),
                LedgerCharge(provider: "perplexity", cents: 180),
            ]
        )
        XCTAssertTrue(right.totalsAgree)
    }

    func testTheTwoRowKindsTakeDisjointStates() {
        // A run is never refunded and a purchase is never cancelled. The union
        // of the two subsets must be the whole vocabulary, or some state exists
        // that no row can hold and no client will ever render.
        let run = Set(LedgerRunState.allCases.map(\.rawValue))
        let purchase = Set(LedgerPurchaseState.allCases.map(\.rawValue))
        XCTAssertEqual(run.union(purchase), Set(LedgerState.allCases.map(\.rawValue)))
        XCTAssertFalse(run.contains(LedgerState.refunded.rawValue))
        XCTAssertFalse(purchase.contains(LedgerState.cancelled.rawValue))
    }

    // MARK: - The basis

    func testTheBasisNoteIsTheContractsOwnSentence() {
        // Byte-identical with `LEDGER_BASIS_NOTE`. Two clients must not tell one
        // user two different things about where the number came from.
        XCTAssertEqual(
            Ledger.basisNote,
            "Dossier's own committed and settled figures. Your provider's console is the billing record and may differ."
        )
    }
}
