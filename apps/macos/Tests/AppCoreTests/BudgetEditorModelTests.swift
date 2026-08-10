import XCTest
@testable import AppCore

/// The sheet that produces the only spending ceiling this Mac has.
///
/// Its parse is the one place a human types a decimal into a system that holds
/// money in integer cents, which is why the arithmetic is asserted rather than
/// trusted: a ceiling one cent below the one somebody typed refuses runs for a
/// reason nothing on screen could explain.
final class BudgetEditorModelTests: XCTestCase {

    private let openai = ProviderDescriptorLite.all.first { $0.id == "openai" }!

    private func model(limitCents: Int = 2500, threshold: Double = 0.8) -> BudgetEditorModel {
        BudgetEditorModel(
            descriptor: openai,
            limitCents: limitCents,
            warnThreshold: threshold,
            periodResetLabel: "1 Sep"
        )
    }

    // MARK: - Money

    /// `$17.40` has no binary representation. `Double("17.40")! * 100` is
    /// `1739.999…`, which truncates to 1739 — a ceiling one cent short. The whole
    /// product holds cents for this reason and this is the one place a decimal
    /// enters it.
    func testTheAmountsThatBreakBinaryArithmeticParseExactly() {
        let cases: [(String, Int)] = [
            ("17.40", 1740),
            ("$17.40", 1740),
            ("0.29", 29),
            ("1.15", 115),
            ("$1,234.56", 123_456),
            ("25", 2500),
            (" 25.00 ", 2500),
        ]
        for (text, expected) in cases {
            guard case let .success(cents) = BudgetEditorModel.cents(from: text) else {
                return XCTFail("`\(text)` should parse")
            }
            XCTAssertEqual(cents, expected, "`\(text)`")
        }
    }

    func testAnUnreadableAmountIsRefusedRatherThanRoundedToWhatItMightHaveMeant() {
        // `1.2.3` and `25abc` are the ones that mattered: `Decimal(string:)`
        // reads as far as it understands and stops, so both silently became a
        // ceiling before the shape was checked first.
        for text in ["twenty-five", "", "  ", "$", "1.2.3", "abc123", "25abc", "25.", ".5", "1e3"] {
            guard case .failure = BudgetEditorModel.cents(from: text) else {
                return XCTFail("`\(text)` must not become a ceiling")
            }
        }
    }

    func testANegativeAmountAndOneAboveTheCapAreBothRefused() {
        guard case let .failure(negative) = BudgetEditorModel.cents(from: "-5") else {
            return XCTFail("a negative ceiling must be refused")
        }
        XCTAssertEqual(negative, .negative)

        let tooBig = String(BudgetEditorModel.maximumLimitCents / 100 + 1)
        guard case let .failure(over) = BudgetEditorModel.cents(from: tooBig) else {
            return XCTFail("a ceiling above the cap must be refused")
        }
        XCTAssertEqual(over, .aboveMaximum)
        XCTAssertTrue(over.message.contains("Nothing was changed"))
    }

    /// An empty field is not zero, and the message says what to press instead.
    /// Treating it as zero would silently clear a ceiling somebody only meant to
    /// look at.
    func testAnEmptyFieldSaysWhatToPressRatherThanClearingTheCeiling() {
        guard case let .failure(invalid) = BudgetEditorModel.cents(from: "") else {
            return XCTFail("empty must not clear")
        }
        XCTAssertTrue(invalid.message.contains("Clear this budget"))
    }

    // MARK: - What opens, and what is written

    /// `$0.00` in the box reads as a ceiling of zero, which would refuse every run
    /// on that key. An absent budget opens empty.
    func testWithNoBudgetTheFieldOpensEmptyRatherThanAtZero() {
        XCTAssertEqual(model(limitCents: 0).amountFieldValue, "")
        XCTAssertEqual(model(limitCents: 2500).amountFieldValue, "$25.00")
    }

    func testTheSavePayloadCarriesFourKeysAndNoneOfThemIsASecret() throws {
        let payload = try model().savePayload(amount: "$60.00", threshold: 0.9).get()

        XCTAssertEqual(Set(payload.keys), [
            IntentPayload.provider,
            IntentPayload.limitCents,
            IntentPayload.warnThreshold,
            IntentPayload.period,
        ])
        XCTAssertEqual(payload[IntentPayload.provider], "openai")
        XCTAssertEqual(payload[IntentPayload.limitCents], "6000")
        XCTAssertEqual(payload[IntentPayload.warnThreshold], "0.9")
        XCTAssertEqual(payload[IntentPayload.period], "calendar-month")
    }

    /// Clearing writes an explicit zero. The store removes the row on a zero, so
    /// "no budget" has one representation and `limits()` cannot produce a ceiling
    /// nobody meant.
    func testClearingWritesAnExplicitZero() {
        XCTAssertEqual(model().clearPayload[IntentPayload.limitCents], "0")
        XCTAssertEqual(model().clearPayload[IntentPayload.provider], "openai")
    }

    func testAnUnreadableAmountWritesNoPayloadAtAll() {
        guard case .failure = model().savePayload(amount: "lots", threshold: 0.8) else {
            return XCTFail("an unreadable amount must not become an intent")
        }
    }

    // MARK: - The period, and the threshold

    /// Stated rather than offered. `packages/contract` carries one selectable
    /// period and records that widening the accepted set before a picker existed
    /// was a reachable 500.
    func testThePeriodIsStatedAndTheResetDateIsTheWritersOwn() {
        XCTAssertEqual(BudgetEditorModel.periodTitle, "Calendar month")
        XCTAssertTrue(model().periodLine.contains("resets 1 Sep"))
        // The writer supplies the reset label and leaves it empty when the period
        // could not be named. `ShellStore` passes the row's, which is empty when
        // there is no budget — a date nobody computed is never printed.
        let unnamed = BudgetEditorModel(descriptor: openai, limitCents: 0, periodResetLabel: "")
        XCTAssertFalse(
            unnamed.periodLine.contains("resets"),
            "a reset date nobody computed must not be printed"
        )
    }

    func testTheOfferedThresholdsLeadWithTheContractsDefault() {
        XCTAssertEqual(BudgetEditorModel.offeredThresholds.first, 0.8)
        XCTAssertEqual(BudgetEditorModel.thresholdTitle(0.8), "80% of the ceiling")
        for value in BudgetEditorModel.offeredThresholds {
            XCTAssertTrue(value >= 0.5 && value < 1, "\(value) is outside the contract's range")
        }
    }

    // MARK: - A11

    /// **Zero.** `KeysBudgetsModel` spends none because a breached card already
    /// carries an `--error` border and wash; a sheet drawn over that screen
    /// inherits the argument, so `Save budget` is ink-filled rather than proof.
    func testTheEditorSpendsNoFilledRed() {
        XCTAssertEqual(model().accentBudget.filledRedMoments, [])
        XCTAssertTrue(model().accentBudget.isWithinBudget)
    }

    // MARK: - The row it opens from

    /// The ceiling the sheet opens on comes from the card beside it, in `Decimal`
    /// for the reason `percentUsed` is: `$17.40 * 100` in binary is `1739.999…`.
    func testTheRowsCeilingInCentsIsExact() {
        let row = KeysBudgetsModel.Row(
            descriptor: openai,
            presence: KeyPresence(provider: "openai", maskedKey: nil),
            budget: StatusSnapshot.Budget(
                id: "openai", provider: "OpenAI", spent: 0,
                limit: Decimal(string: "17.40")!, period: "Aug"
            )
        )
        XCTAssertEqual(row.limitCents, 1740)
        XCTAssertEqual(row.resetLabel, "1 Sep")
    }
}
