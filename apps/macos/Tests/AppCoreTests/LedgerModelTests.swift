import XCTest
import DossierKit
@testable import AppCore

/// The Ledger section's decisions, asserted as values.
///
/// The rule this section exists to protect — **no row is ever a bare amount and
/// a timestamp** — is checked against `LedgerModel` rather than against a
/// rendered view, because a view snapshot can contain the right words for the
/// wrong reason and keeps passing after someone deletes the element carrying
/// them.
final class LedgerModelTests: XCTestCase {

    private let zone = "Pacific/Auckland"

    private func makeEntry(
        runId: String = "dr_8fe3a686",
        state: LedgerRunState = .settled,
        amountCents: Int = 410,
        engine: LedgerEngine = .provider(id: "gemini", tier: .max),
        panel: LedgerPanel? = .providers(count: 5),
        label: RunLabel? = nil
    ) -> LedgerEntry {
        .run(LedgerRunEntry(
            runId: runId,
            label: label ?? RunLabel(
                title: "Vector DB memory claims, vendor by vendor",
                summary: "Five vendors publish memory figures at 10M vectors; two are corroborated.",
                provenance: .generated
            ),
            amountCents: amountCents,
            state: state,
            at: 1_786_154_940_000,
            engine: engine,
            panel: panel,
            charges: amountCents == 0 ? [] : [LedgerCharge(provider: "gemini", cents: amountCents)]
        ))
    }

    private func makePurchase(
        purchaseId: String = "cp_7a21",
        amountCents: Int = 2_500,
        state: LedgerPurchaseState = .settled
    ) -> LedgerEntry {
        .creditPurchase(LedgerPurchaseEntry(
            purchaseId: purchaseId,
            label: LedgerPurchaseText.label(amountCents),
            amountCents: amountCents,
            state: state,
            at: 1_786_160_000_000
        ))
    }

    private func page(
        entries: [LedgerEntry],
        runCount: Int? = nil,
        totalCents: Int = 5860,
        nextCursor: String? = nil
    ) -> LedgerPage {
        LedgerPage(
            entries: entries,
            summary: LedgerSummary(
                periodLabel: "Aug",
                longLabel: "August 2026",
                totalCents: totalCents,
                runCount: runCount ?? entries.count
            ),
            nextCursor: nextCursor,
            basisNote: Ledger.basisNote,
            zone: zone,
            now: 1_786_154_940_000
        )
    }

    // MARK: - The row

    func testTheRowCarriesWordsAndAMonoMetaLine() {
        let model = LedgerModel(page: page(entries: [makeEntry()], runCount: 11))
        let row = model.rows[0]
        XCTAssertEqual(row.title, "Vector DB memory claims, vendor by vendor")
        XCTAssertTrue(row.summary.contains("Five vendors publish"))
        XCTAssertEqual(row.meta, "8 Aug 14:09 · gemini max · panel of 5")
        XCTAssertEqual(row.amount, "$4.10")
        XCTAssertEqual(row.amountStyle, LedgerRow.AmountStyle.normal)
    }

    func testAFreePanelRunIsShownAtZeroAndFaint() {
        let free = makeEntry(amountCents: 0, engine: .freePanel, panel: .clis(count: 4))
        let model = LedgerModel(page: page(entries: [free]))
        XCTAssertEqual(model.rows[0].amount, "$0.00")
        XCTAssertEqual(model.rows[0].amountStyle, LedgerRow.AmountStyle.faint)
        XCTAssertEqual(model.rows[0].meta, "8 Aug 14:09 · free panel · 4 CLIs")
    }

    func testACancelledRunKeepsItsMoneyAtFullWeight() {
        let cancelled = makeEntry(
            state: .cancelled,
            amountCents: 90,
            panel: nil,
            label: RunLabel(
                title: "Reddit sentiment on managed Postgres pricing",
                summary: "Cancelled after 4 minutes — the estimate already committed is not refunded.",
                provenance: .generated
            )
        )
        let model = LedgerModel(page: page(entries: [cancelled]))
        XCTAssertEqual(model.rows[0].amount, "$0.90")
        // Never faint and never struck through: the money really was spent, and
        // dimming it would be a claim about the balance that is not true.
        XCTAssertEqual(model.rows[0].amountStyle, LedgerRow.AmountStyle.normal)
        XCTAssertEqual(model.rows[0].meta, "8 Aug 14:09 · cancelled")
    }

    func testAnInFlightRowBorrowsNothingFromTheRunSurface() {
        let model = LedgerModel(page: page(entries: [makeEntry(state: .committed)]))
        let row = model.rows[0]
        XCTAssertTrue(row.meta.contains("committed"))
        // No fake progress figure anywhere near a ledger row (DESIGN.md §5).
        XCTAssertNil(row.meta.range(of: #"\d+%"#, options: .regularExpression))
        XCTAssertNil(row.amount.range(of: #"\d+%"#, options: .regularExpression))
        // And no band: a committed amount is money already reserved.
        XCTAssertFalse(row.amount.contains("–"))
        XCTAssertFalse(row.amount.contains("~"))
    }

    // MARK: - The period

    func testTheTotalCoversThePeriodAndNotThePage() {
        let model = LedgerModel(page: page(entries: [makeEntry()], runCount: 11))
        XCTAssertEqual(model.periodHeading, "August 2026")
        XCTAssertEqual(model.periodTotal, "$58.60 across 11 runs")
        XCTAssertEqual(model.showing, "Showing 1 of 11")
    }

    func testNoShowingLineWhenThePageIsThePeriod() {
        let model = LedgerModel(page: page(entries: [makeEntry()], runCount: 1, totalCents: 410))
        XCTAssertNil(model.showing)
    }

    func testAnUnloadedLedgerIsNotAnEmptyOne() {
        // "No transactions yet" is a claim about the account. Showing it before
        // anything has been fetched tells a person their history is gone.
        XCTAssertFalse(LedgerModel.unloaded.hasLoaded)
        XCTAssertFalse(LedgerModel.unloaded.isEmpty)

        let empty = LedgerModel(page: page(entries: [], runCount: 0, totalCents: 0))
        XCTAssertTrue(empty.hasLoaded)
        XCTAssertTrue(empty.isEmpty)
    }

    func testTheBasisIsCarriedOntoTheSection() {
        let model = LedgerModel(page: page(entries: [makeEntry()]))
        XCTAssertEqual(model.basisNote, Ledger.basisNote)
        XCTAssertTrue(model.basisNote.contains("may differ"))
    }

    // MARK: - The rule

    func testNoStateProducesABareRow() {
        let model = LedgerModel(page: page(entries: [
            makeEntry(runId: "a", state: .committed),
            makeEntry(runId: "b", state: .settled),
            makeEntry(runId: "c", state: .cancelled),
            makeEntry(runId: "d", amountCents: 0, engine: .freePanel, panel: .clis(count: 4)),
            makeEntry(
                runId: "e",
                label: RunLabelFactory.fromQuestion("a question", provenance: .unavailable)
            ),
        ]))
        XCTAssertEqual(model.rows.count, 5)
        XCTAssertFalse(model.hasBareRow)
        for row in model.rows {
            XCTAssertFalse(row.title.trimmingCharacters(in: CharacterSet.whitespaces).isEmpty)
            XCTAssertFalse(row.summary.trimmingCharacters(in: CharacterSet.whitespaces).isEmpty)
        }
    }

    func testTheBareRowCheckCanActuallyFail() {
        // The negative control. A checker that cannot report the defect it
        // exists to find is not a check — the lesson this repo paid for once
        // with a contrast filter that excluded the pair it was measuring.
        let blank = LedgerModel(page: page(entries: [
            makeEntry(label: RunLabel(title: "A title", summary: "   ", provenance: .generated))
        ]))
        XCTAssertTrue(blank.hasBareRow)
    }

    func testAnUnavailableTitleStatesItselfRatherThanGoingBlank() {
        let model = LedgerModel(page: page(entries: [
            makeEntry(label: RunLabelFactory.fromQuestion(
                "What are the licence obligations for bundled fonts?",
                provenance: .unavailable
            ))
        ]))
        XCTAssertEqual(model.rows[0].summary, "The title for this run could not be generated.")
        XCTAssertFalse(model.rows[0].title.isEmpty)
    }
    // MARK: - A credit purchase, in the same list

    func testAPurchaseRendersAsARowRatherThanAnException() {
        let model = LedgerModel(page: page(entries: [makePurchase()]))
        let row = model.rows[0]
        XCTAssertEqual(row.kind, .creditPurchase)
        XCTAssertEqual(row.entryId, "cp_7a21")
        XCTAssertEqual(row.title, "Credit top-up")
        XCTAssertTrue(row.summary.contains("$25.00 added"))
        XCTAssertEqual(row.meta, "8 Aug 15:33 · credit top-up")
        XCTAssertEqual(row.amount, "+$25.00")
        XCTAssertEqual(row.amountStyle, .normal)
    }

    func testAPurchaseIsNeverABareRow() {
        // The ledger's own rule covers the new kind without a new mechanism.
        let model = LedgerModel(page: page(entries: [makePurchase(), makeEntry()]))
        XCTAssertFalse(model.hasBareRow)
    }

    func testEveryRowKeysUniquelyAcrossBothKinds() {
        // `ForEach` reuses a row whose id repeats, and a purchase keyed on a
        // field only a run has would key `nil`.
        let model = LedgerModel(
            page: page(entries: [makePurchase(), makeEntry(), makePurchase(purchaseId: "cp_2")])
        )
        let ids = model.rows.map(\.id)
        XCTAssertEqual(ids, ["cp_7a21", "dr_8fe3a686", "cp_2"])
        XCTAssertEqual(Set(ids).count, 3)
    }

}
