import XCTest
@testable import AppCore

/// The producer behind the `.budget` attention row.
///
/// `needsAttention` has counted a breached budget since it was written, and
/// nothing ever produced a row for it — so the menu bar grew its dot and
/// `PopoverView`, which hides the section when the list is empty, showed nothing.
/// The kind, its title and its chip were already there and had never been
/// reached by a value.
final class BudgetAttentionTests: XCTestCase {

    private func budget(
        id: String = "openai",
        provider: String = "OpenAI",
        spent: Decimal,
        limit: Decimal,
        period: String = "Aug"
    ) -> StatusSnapshot.Budget {
        StatusSnapshot.Budget(
            id: id, provider: provider, spent: spent, limit: limit, period: period
        )
    }

    // MARK: - A1

    /// The sentence names all four facts, because a row that says only "a budget
    /// needs attention" sends a person to go and find out which one.
    func testABreachedBudgetProducesOneRowNamingProviderSpendCeilingAndPeriod() {
        let rows = BudgetAttention.rows(for: [budget(spent: 26.10, limit: 25)])

        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(rows.first?.kind, .budget)
        XCTAssertEqual(
            rows.first?.message,
            "OpenAI has spent $26.10 of its $25 ceiling for Aug.",
            "the mock's sentence, built from the shared money formatter"
        )
    }

    /// Exactly at the ceiling is breached. `BudgetPresentation.resolve` decides
    /// that with `raw >= 1`, and this producer does not get a second opinion.
    func testSpendingExactlyTheCeilingIsABreach() {
        XCTAssertEqual(BudgetAttention.rows(for: [budget(spent: 25, limit: 25)]).count, 1)
    }

    // MARK: - A2 — the dot's meaning is unchanged

    /// The one that would widen what the menu bar dot means. DESIGN.md warns on
    /// approach *on a screen a person opened*; lighting the dot at 80% is a
    /// different claim and is deferred, so the warning tone produces no row.
    func testABudgetAtTheWarningToneProducesNoRow() {
        let warning = budget(spent: 21, limit: 25)
        XCTAssertEqual(warning.presentation.tone, .warning, "the fixture must actually warn")
        XCTAssertTrue(BudgetAttention.rows(for: [warning]).isEmpty)
    }

    func testABudgetWellUnderItsCeilingProducesNoRow() {
        let normal = budget(spent: 5, limit: 25)
        XCTAssertEqual(normal.presentation.tone, .normal)
        XCTAssertTrue(BudgetAttention.rows(for: [normal]).isEmpty)
    }

    // MARK: - A3

    /// No ceiling set is an ABSENT budget, not a breached one — the same
    /// distinction `BudgetPosition.resolve` refuses to collapse. A Mac with no
    /// budgets at all must not grow a dot.
    func testABudgetWithNoCeilingProducesNoRow() {
        XCTAssertTrue(BudgetAttention.rows(for: [budget(spent: 40, limit: 0)]).isEmpty)
    }

    func testNoBudgetsProduceNoRows() {
        XCTAssertTrue(BudgetAttention.rows(for: []).isEmpty)
    }

    // MARK: - Identity

    /// Keyed on the budget, so the row is stable as ticks pass and other budgets
    /// come and go — and cannot collide with the host's `refusal-N` ids.
    func testTheRowIdIsKeyedOnTheBudgetAndIsStable() {
        let breached = budget(spent: 26, limit: 25)
        let first = BudgetAttention.rows(for: [breached])
        let second = BudgetAttention.rows(for: [budget(spent: 5, limit: 25, period: "Jul"), breached])

        XCTAssertEqual(first.first?.id, "budget-openai")
        XCTAssertEqual(second.first?.id, "budget-openai", "position must not change the id")
    }

    func testEachBreachedBudgetGetsItsOwnRow() {
        let rows = BudgetAttention.rows(for: [
            budget(id: "openai", provider: "OpenAI", spent: 26, limit: 25),
            budget(id: "gemini", provider: "Gemini", spent: 3, limit: 25),
            budget(id: "xai", provider: "xAI", spent: 61, limit: 60),
        ])

        XCTAssertEqual(rows.map(\.id), ["budget-openai", "budget-xai"])
    }

    // MARK: - A10: the accent budget

    /// The producer emits a message and a kind. It has no meter, no fill and no
    /// style — so "a breached budget is never a filled red bar" holds because
    /// there is nothing here that could draw one.
    func testTheRowCarriesNoMeterAndThereforeNoFilledRed() {
        let row = BudgetAttention.rows(for: [budget(spent: 26, limit: 25)]).first
        let mirror = Mirror(reflecting: try! XCTUnwrap(row))

        XCTAssertEqual(
            Set(mirror.children.compactMap(\.label)), ["id", "kind", "message"],
            "an attention row is a chip and a sentence; a meter here would be a second red"
        )
    }
}

/// The kind vocabulary itself — what every case says, and the property that let
/// a case be added at all.
final class AttentionKindTests: XCTestCase {

    // MARK: - A9

    /// `isWarning` was `kind != .suppressed`, so every kind added after it became
    /// a warning without anyone choosing. It is a switch now, and this iterates
    /// `CaseIterable` so a future case cannot arrive without appearing here.
    func testEveryKindsToneIsAStatedChoiceAndOnlySuppressionIsNeutral() {
        let neutral = StatusSnapshot.Attention.Kind.allCases.filter {
            !PopoverModel.AttentionRow.isWarning($0)
        }
        XCTAssertEqual(neutral, [.suppressed], "nothing went wrong is the only non-warning")
    }

    /// Every kind is headed and chipped. A row this build cannot name is still a
    /// row somebody was meant to see.
    func testEveryKindHasATitleAndAChip() {
        for kind in StatusSnapshot.Attention.Kind.allCases {
            XCTAssertFalse(
                PopoverModel.AttentionRow.title(for: kind).isEmpty, "title for \(kind)"
            )
            XCTAssertFalse(
                PopoverModel.AttentionRow.chipTitle(for: kind).isEmpty, "chip for \(kind)"
            )
        }
    }

    /// A delivery failure and a suppression must not read as the same sentence.
    /// One is "nothing was sent", the other is "something was sent and did not
    /// arrive", and a person reading the list has to be able to tell which.
    func testDeliveryAndSuppressionAreDistinctSentences() {
        let delivery = PopoverModel.AttentionRow.title(for: .delivery)
        let suppressed = PopoverModel.AttentionRow.title(for: .suppressed)

        XCTAssertEqual(delivery, "A progress report did not get through")
        XCTAssertEqual(suppressed, "Progress is not reaching your other devices")
        XCTAssertNotEqual(delivery, suppressed)
        XCTAssertEqual(PopoverModel.AttentionRow.chipTitle(for: .delivery), "Failed")
        XCTAssertEqual(PopoverModel.AttentionRow.chipTitle(for: .suppressed), "Not sent")
    }

    // MARK: - A7

    /// The property that makes adding a kind safe, asserted from the point of
    /// view it matters from: a build that has never heard of the case.
    ///
    /// `attention` is decoded with `decodeIfPresent([Attention].self)`, and a
    /// synthesised enum decoder throws on an unknown raw value. A throw there
    /// propagates and `StatusReader` degrades the WHOLE snapshot to `.empty`, so
    /// one unknown row would blank the budgets, the fleet and the runs together —
    /// `DOS-ios-shell`'s shipped bug. `delivery` was added under that protection,
    /// and this is the pin on it: a row from a build newer than this one costs
    /// its own row and nothing else.
    func testAKindFromANewerBuildCostsItsRowAndNotTheSnapshot() throws {
        let json = #"""
        {
          "version": 1,
          "budgets": [
            { "id": "openai", "provider": "OpenAI", "spent": 26, "limit": 25, "period": "Aug" }
          ],
          "attention": [
            { "id": "d", "kind": "delivery", "message": "The fleet rejected this Mac's credential." },
            { "id": "z", "kind": "aKindNoBuildHasShippedYet", "message": "from the future" }
          ]
        }
        """#
        let snapshot = try JSONDecoder().decode(StatusSnapshot.self, from: Data(json.utf8))

        XCTAssertEqual(snapshot.attention.map(\.kind), [.delivery, .unrecognised])
        XCTAssertEqual(snapshot.attention.last?.message, "from the future")
        XCTAssertEqual(snapshot.budgets.count, 1, "the rest of the snapshot must survive")
    }

    // MARK: - A8

    /// `needsAttention`'s extra clauses are redundant for anything this build
    /// composes and load-bearing for anything an older one wrote. A status file
    /// from before the budget producer carries the breach and no row, and the dot
    /// must still light for it — which is why those clauses were not deleted once
    /// every one of them gained a producer.
    func testAnOlderFilesBreachedBudgetStillRaisesTheDotWithNoRow() throws {
        let json = #"""
        {
          "version": 1,
          "budgets": [
            { "id": "openai", "provider": "OpenAI", "spent": 26, "limit": 25, "period": "Aug" }
          ],
          "attention": []
        }
        """#
        let snapshot = try JSONDecoder().decode(StatusSnapshot.self, from: Data(json.utf8))

        XCTAssertTrue(snapshot.attention.isEmpty, "the older build wrote no row")
        XCTAssertTrue(snapshot.needsAttention, "and the dot must still light")
    }
}
