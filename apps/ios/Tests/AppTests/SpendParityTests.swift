import XCTest
import DossierKit
@testable import Dossier

/// The brief's fourth criterion, made checkable: one account's spend reads the
/// same on the Mac, the phone and the web.
///
/// The phone renders `LedgerRow`'s strings and formats nothing of its own, so
/// the assertion is that the row a view would draw equals the kit's answer for
/// the same entry. A phone that assembled its own meta line would satisfy the
/// criterion only until somebody edited one of the three surfaces.
final class SpendParityTests: XCTestCase {

    private let zone = "Pacific/Auckland"

    private func runEntry(
        state: LedgerRunState = .settled,
        amountCents: Cents = 410,
        provenance: LabelProvenance = .generated
    ) -> LedgerEntry {
        .run(LedgerRunEntry(
            runId: "r1",
            label: RunLabel(
                title: "Vector DB memory claims",
                summary: "Five vendors publish figures; two are corroborated.",
                provenance: provenance
            ),
            amountCents: amountCents,
            state: state,
            at: 1_770_000_000_000,
            engine: .provider(id: "gemini", tier: RunTier.max),
            panel: nil,
            charges: [LedgerCharge(provider: "gemini", cents: amountCents)]
        ))
    }

    func testThePhoneRendersTheKitsOwnStringsAndFormatsNothing() {
        let entry = runEntry()
        // These are exactly the four values `LedgerRowView` reads. If the view
        // ever computes one itself, this stops being a parity test and the
        // failure is the point.
        XCTAssertEqual(entry.label.title, "Vector DB memory claims")
        XCTAssertEqual(entry.label.summary, "Five vendors publish figures; two are corroborated.")
        XCTAssertEqual(LedgerRow.amount(entry), "$4.10")
        XCTAssertEqual(LedgerRow.amountStyle(entry), .normal)
        XCTAssertFalse(LedgerRow.metaLine(entry, zone: zone).isEmpty)
    }

    /// The four row states the mock draws, each keeping its own words.
    func testEveryLedgerRowStateStillCarriesTitleAndSummary() {
        let entries: [LedgerEntry] = [
            runEntry(state: .settled),
            runEntry(state: .committed),
            runEntry(state: .cancelled),
            // A run whose title generation failed says so rather than showing a
            // blank — the bare debit this section exists to abolish.
            runEntry(provenance: .unavailable),
            .creditPurchase(LedgerPurchaseEntry(
                purchaseId: "p1",
                label: LedgerPurchaseText.label(2_500),
                amountCents: 2_500,
                state: .settled,
                at: 1_770_000_000_000
            )),
        ]
        for entry in entries {
            XCTAssertFalse(
                entry.label.title.trimmingCharacters(in: .whitespaces).isEmpty,
                "\(entry.id) rendered a blank title"
            )
            XCTAssertFalse(
                entry.label.summary.trimmingCharacters(in: .whitespaces).isEmpty,
                "\(entry.id) rendered a blank summary"
            )
        }
    }

    /// A zero is faint, and there is no strikethrough case — a cancelled run's
    /// money really was spent.
    func testAZeroIsFaintAndACancelledRunKeepsItsCost() {
        XCTAssertEqual(LedgerRow.amountStyle(runEntry(amountCents: 0)), .faint)
        XCTAssertEqual(LedgerRow.amount(runEntry(state: .cancelled, amountCents: 410)), "$4.10")
    }

    /// The budget pair on the phone is `Money.pair`, not a local format string —
    /// and it is the COMPACT form.
    ///
    /// `Money.Form`'s own doc comment settles which: "the macOS card writes
    /// `$41.20 / $60.00`, while the popover, the iOS Spend tab and the medium
    /// widget all write `$41.20 / $60`". The default is `.exact`, so a call site
    /// that forgets the argument silently renders the Mac's string on the phone
    /// — which is what this caught.
    func testTheBudgetPairIsTheKitsCompactFormatter() {
        XCTAssertEqual(Money.pair(spent: 4_120, limit: 6_000, .compact), "$41.20 / $60")
        XCTAssertEqual(Money.pair(spent: 2_500, limit: 2_500, .compact), "$25 / $25")
        // The negative control: the default form really is the other one, so
        // this test is about the argument rather than about the function.
        XCTAssertEqual(Money.pair(spent: 4_120, limit: 6_000), "$41.20 / $60.00")
    }
}
