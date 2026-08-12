import XCTest
@testable import DossierKit

/// The Swift budget rules must be the TypeScript budget rules.
///
/// The Mac is the keyholder and can refuse a run with no server involved, so it
/// reaches this verdict on its own. Two implementations of a spending limit that
/// disagree is not an inconsistency — it is a way to spend money the user said
/// not to spend.
///
/// This suite reads `packages/contract/src/budget.fixtures.json`, the same file
/// `budget.test.ts` reads, so the two sides are pinned to each other rather than
/// each to itself (CP §6.10). Editing either implementation alone fails here.
final class BudgetParityTests: XCTestCase {

    // MARK: - The shared fixture table

    private struct Fixtures: Decodable {
        struct Position: Decodable {
            let name: String
            let limitCents: Int
            let settledCents: Int
            let committedCents: Int
            let warnThreshold: Double
            let tone: String
            let meter: String
            let meterFraction: Double
            let remainingCents: Int
            let pairExact: String
            let pairCompact: String
        }
        struct MoneyCase: Decodable {
            let cents: Int
            let exact: String
            let compact: String
        }
        struct MaskCase: Decodable {
            let key: String
            let prefix: String
            let masked: String
        }
        struct NoticeCase: Decodable {
            struct Latch: Decodable {
                let periodStart: Int
                let warnedAt: Int?
                let breachedAt: Int?
            }
            let name: String
            let limitCents: Int
            let settledCents: Int
            let committedCents: Int
            let warnThreshold: Double
            let notice: Latch
            let periodStart: Int
            let expect: [String]
        }
        struct ProviderCase: Decodable {
            let id: String
            let label: String
            let consoleUrl: String
            let keyPrefix: String
        }
        let providers: [ProviderCase]
        let positions: [Position]
        let money: [MoneyCase]
        let masks: [MaskCase]
        let notices: [NoticeCase]
    }

    /// Located from `#filePath` rather than bundled as an SPM resource: the file
    /// belongs to `packages/contract` and copying it here would create the second
    /// copy this whole approach exists to prevent.
    private static func loadFixtures() throws -> Fixtures {
        let here = URL(fileURLWithPath: #filePath)
        let repoRoot = here
            .deletingLastPathComponent()  // …/Tests/DossierKitTests
            .deletingLastPathComponent()  // …/Tests
            .deletingLastPathComponent()  // …/packages/dossier-kit
            .deletingLastPathComponent()  // …/packages
            .deletingLastPathComponent()  // repo root
        let fixtures = repoRoot
            .appendingPathComponent("packages/contract/src/budget.fixtures.json")
        let data = try Data(contentsOf: fixtures)
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    func testFixtureFileIsReachable() throws {
        // If this fails the parity suite below is silently testing nothing, so
        // it is asserted separately rather than left to a confusing cascade.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.positions.isEmpty)
        XCTAssertFalse(fixtures.notices.isEmpty)
    }

    // MARK: - Position

    func testPositionsMatchTheContract() throws {
        for row in try Self.loadFixtures().positions {
            let position = BudgetPosition.resolve(
                limitCents: row.limitCents,
                settledCents: row.settledCents,
                committedCents: row.committedCents,
                warnThreshold: row.warnThreshold
            )
            XCTAssertEqual(position.tone.rawValue, row.tone, row.name)
            XCTAssertEqual(position.meter.rawValue, row.meter, row.name)
            XCTAssertEqual(position.meterFraction, row.meterFraction, accuracy: 1e-5, row.name)
            XCTAssertEqual(position.remainingCents, row.remainingCents, row.name)
            XCTAssertEqual(
                Money.pair(spent: position.spentCents, limit: position.limitCents, .exact),
                row.pairExact, row.name
            )
            XCTAssertEqual(
                Money.pair(spent: position.spentCents, limit: position.limitCents, .compact),
                row.pairCompact, row.name
            )
        }
    }

    func testAMeterIsNeverRedFilledAtAnySpend() {
        // The rule DESIGN.md §7 calls the easiest thing on this screen to get
        // wrong. The type has no red case; this asserts the enum stayed that way.
        for spent in stride(from: 0, through: 10_000, by: 137) {
            let meter = BudgetPosition.resolve(
                limitCents: 2500, settledCents: spent, committedCents: 0
            ).meter
            XCTAssertTrue(meter == .inkFill || meter == .hatched)
        }
    }

    func testABreachBeyondTheCeilingStatesItsSizeButClampsTheBar() {
        let position = BudgetPosition.resolve(limitCents: 1000, settledCents: 2500, committedCents: 0)
        XCTAssertEqual(position.fraction, 2.5, accuracy: 1e-9)
        // A card that says 100% when the spend is 250% hides the size of the problem.
        XCTAssertEqual(position.meterFraction, 1)
    }

    // MARK: - Money

    func testMoneyFormattingMatchesTheContract() throws {
        for row in try Self.loadFixtures().money {
            XCTAssertEqual(Money.format(row.cents, .exact), row.exact)
            XCTAssertEqual(Money.format(row.cents, .compact), row.compact)
        }
    }

    func testFractionalCentsRoundTowardsRefusing() {
        XCTAssertEqual(Money.centsFromUsd(3.001), 301)
        XCTAssertEqual(Money.centsFromUsd(3), 300)
        XCTAssertEqual(Money.centsFromUsd(0), 0)
        XCTAssertEqual(Money.centsFromUsd(-5), 0)
        XCTAssertEqual(Money.centsFromUsd(.infinity), 0)
        XCTAssertEqual(Money.centsFromUsd(.nan), 0)
    }

    // MARK: - Masking

    func testMaskingMatchesTheContract() throws {
        for row in try Self.loadFixtures().masks {
            XCTAssertEqual(KeyMask.mask(row.key, prefix: row.prefix), row.masked)
        }
    }

    func testAMaskedKeyIsAConstantWidthWhateverTheKeyLength() {
        let short = KeyMask.mask("abcd1234", prefix: "sk-")
        let long = KeyMask.mask(String(repeating: "a", count: 400) + "1234", prefix: "sk-")
        XCTAssertEqual(short, long)
        XCTAssertEqual(short.count, KeyMask.width)
    }

    func testAMaskNeverCarriesTheMiddleOfTheKey() {
        let masked = KeyMask.mask("sk-SUPERSECRETMIDDLE9999", prefix: "sk-")
        XCTAssertFalse(masked.contains("SUPERSECRET"))
        XCTAssertTrue(masked.hasSuffix("9999"))
    }

    // MARK: - The pre-spend decision

    func testARunThatFitsCommitsTheHighEndOfTheBand() {
        let decision = BudgetGuard.decide(
            standings: [ProviderStanding(
                provider: .openai,
                budget: BudgetLimit(provider: .openai, limitCents: 5000),
                settledCents: 1000
            )],
            estimateLowUsd: 3, estimateHighUsd: 7, requested: [.openai]
        )
        guard case let .allowed(commitments) = decision else { return XCTFail("expected allowed") }
        XCTAssertEqual(commitments.count, 1)
        XCTAssertEqual(commitments[0].cents, 700)
    }

    func testARefusalCarriesTheKeyTheEstimateAndTheRemainder() {
        let decision = BudgetGuard.decide(
            standings: [ProviderStanding(
                provider: .openai,
                budget: BudgetLimit(provider: .openai, limitCents: 2500),
                settledCents: 2500,
                periodResetLabel: "1 Sep"
            )],
            estimateLowUsd: 3, estimateHighUsd: 7, requested: [.openai]
        )
        guard case let .refused(refusals, message) = decision else { return XCTFail("expected refused") }
        XCTAssertEqual(message, "This run would exceed the OpenAI budget")
        // Byte-identical to `budget.test.ts` and to the macOS mock's own card.
        XCTAssertEqual(
            refusals[0].message,
            "Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged."
        )
        XCTAssertEqual(refusals[0].remainingCents, 0)
        XCTAssertEqual(refusals[0].periodResetLabel, "1 Sep")
    }

    func testEveryOffendingProviderIsReported() {
        let decision = BudgetGuard.decide(
            standings: [
                ProviderStanding(provider: .openai, budget: BudgetLimit(provider: .openai, limitCents: 100)),
                ProviderStanding(provider: .gemini, budget: BudgetLimit(provider: .gemini, limitCents: 100)),
                ProviderStanding(provider: .perplexity,
                                 budget: BudgetLimit(provider: .perplexity, limitCents: 10_000)),
            ],
            estimateLowUsd: 3, estimateHighUsd: 7,
            requested: [.openai, .gemini, .perplexity]
        )
        guard case let .refused(refusals, message) = decision else { return XCTFail("expected refused") }
        XCTAssertEqual(refusals.map(\.provider), [.openai, .gemini])
        XCTAssertEqual(message, "This run would exceed the OpenAI and Google Gemini budgets")
    }

    func testAnAbsentBudgetIsNotAZeroBudget() {
        let decision = BudgetGuard.decide(
            standings: [ProviderStanding(provider: .xai, budget: nil, settledCents: 999_999)],
            estimateLowUsd: 3, estimateHighUsd: 7, requested: [.xai]
        )
        guard case .allowed = decision else { return XCTFail("an absent ceiling blocks nothing") }
    }

    func testACommittedEstimateIsCountedSoTwoRunsCannotShareOneRemainder() {
        let limit = BudgetLimit(provider: .openai, limitCents: 1000)
        let first = BudgetGuard.decide(
            standings: [ProviderStanding(provider: .openai, budget: limit)],
            estimateLowUsd: 3, estimateHighUsd: 7, requested: [.openai]
        )
        guard case .allowed = first else { return XCTFail("the first run fits") }

        let second = BudgetGuard.decide(
            standings: [ProviderStanding(provider: .openai, budget: limit, committedCents: 700)],
            estimateLowUsd: 3, estimateHighUsd: 7, requested: [.openai]
        )
        guard case .refused = second else { return XCTFail("the second must not fit") }
    }

    func testARunThatFitsToTheLastCentIsAllowed() {
        let decision = BudgetGuard.decide(
            standings: [ProviderStanding(provider: .openai,
                                         budget: BudgetLimit(provider: .openai, limitCents: 700))],
            estimateLowUsd: 3, estimateHighUsd: 7, requested: [.openai]
        )
        guard case .allowed = decision else { return XCTFail("exactly enough is enough") }
    }

    // MARK: - Notices

    func testNoticeDecisionsMatchTheContract() throws {
        for row in try Self.loadFixtures().notices {
            let position = BudgetPosition.resolve(
                limitCents: row.limitCents,
                settledCents: row.settledCents,
                committedCents: row.committedCents,
                warnThreshold: row.warnThreshold
            )
            let kinds = BudgetNotifier.decide(
                position: position,
                notice: BudgetNotice(periodStart: row.notice.periodStart,
                                     warnedAt: row.notice.warnedAt,
                                     breachedAt: row.notice.breachedAt),
                periodStart: row.periodStart,
                warnThreshold: row.warnThreshold
            )
            XCTAssertEqual(kinds.map(\.rawValue), row.expect, row.name)
        }
    }

    func testALatchClearsOnlyWhenThePeriodMoves() {
        let latched = BudgetNotifier.apply(
            BudgetNotice(periodStart: 5), kinds: [.warn], periodStart: 5, now: 99
        )
        XCTAssertEqual(latched.warnedAt, 99)
        XCTAssertNil(latched.breachedAt)

        let sameParade = BudgetNotifier.apply(latched, kinds: [], periodStart: 5, now: 200)
        XCTAssertEqual(sameParade.warnedAt, 99, "an idempotent re-apply must not move the latch")

        let rolled = BudgetNotifier.apply(latched, kinds: [], periodStart: 9, now: 200)
        XCTAssertNil(rolled.warnedAt)
        XCTAssertEqual(rolled.periodStart, 9)
    }

    func testNoticeCopyMatchesTheiOSPush() {
        let position = BudgetPosition.resolve(limitCents: 2000, settledCents: 1740, committedCents: 0)
        let copy = BudgetNotifier.copy(
            provider: .perplexity, kind: .warn, position: position, periodResetLabel: "1 Sep"
        )
        // Verbatim from `dossier-ios-mock.html`'s push figure.
        XCTAssertEqual(copy.title, "Perplexity budget at 87%")
        XCTAssertEqual(copy.body, "$2.60 left of $20 this month. A max run would be refused.")
    }

    // MARK: - Periods

    func testTheCalendarMonthWindowIsHalfOpenAndLabelledLikeTheMocks() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Pacific/Auckland"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let mid = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 8, day: 15)))

        let august = try XCTUnwrap(BudgetPeriods.window(.calendarMonth, now: mid, timeZone: zone))
        XCTAssertEqual(august.label, "Aug")
        XCTAssertEqual(august.longLabel, "August")
        XCTAssertEqual(august.resetLabel, "1 Sep")

        // Half-open: the instant August ends is the instant September begins,
        // so a spend on the boundary is counted once and in the new period.
        let september = try XCTUnwrap(BudgetPeriods.window(.calendarMonth, now: august.end, timeZone: zone))
        XCTAssertEqual(september.start, august.end)
        XCTAssertEqual(september.label, "Sep")
    }

    func testDecemberRollsTheYearOver() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Pacific/Auckland"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let mid = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 20)))
        let window = try XCTUnwrap(BudgetPeriods.window(.calendarMonth, now: mid, timeZone: zone))
        XCTAssertEqual(window.resetLabel, "1 Jan")
        XCTAssertEqual(calendar.component(.year, from: window.end), 2027)
    }

    func testAnUnimplementedPeriodReturnsNilRatherThanQuietlyGoingMonthly() {
        let zone = TimeZone(identifier: "UTC")!
        XCTAssertNil(BudgetPeriods.window(.rolling30d, now: Date(), timeZone: zone))
        XCTAssertNil(BudgetPeriods.window(.providerCycle, now: Date(), timeZone: zone))
    }

    /// Why no wire type decodes `period` as this enum
    /// (`spec-DOS-budget-period-picker` §3).
    ///
    /// `BudgetPeriod` is a `String`-raw `Codable` enum, so a value outside its
    /// three cases **throws** — and a throw inside a decoder takes down the whole
    /// response, not the one field. That is why `apps/ios` declares
    /// `WireBudget.period` as `String` rather than as this type, and why
    /// `BudgetLimitStore.Row.period` on the Mac is a `String` too.
    ///
    /// Both are deliberate and neither is obvious from the declaration, which is
    /// exactly how they get "tidied" into the failure `DOS-ios-shell` already
    /// shipped: one missing `KeyStorageState` case failed the entire
    /// `GET /v1/budgets` response and emptied the spend screen. This test states
    /// the hazard next to the type, so the next person to reach for the enum on
    /// a wire type reads the reason first.
    func testTheRawEnumThrowsOnAnUnknownPeriodWhichIsWhyTheWireCarriesAString() throws {
        XCTAssertNil(BudgetPeriod(rawValue: "lunar-fortnight"))

        // The decoder half, demonstrated rather than described.
        struct Strict: Decodable { let period: BudgetPeriod }
        struct Lenient: Decodable { let period: String }
        let json = Data(#"{"period":"lunar-fortnight"}"#.utf8)

        XCTAssertThrowsError(try JSONDecoder().decode(Strict.self, from: json)) { error in
            guard case DecodingError.dataCorrupted = error else {
                return XCTFail("an unknown raw value must fail as a corrupted-data decode")
            }
        }
        // The shape the wire types actually use, and the reason they use it.
        XCTAssertEqual(try JSONDecoder().decode(Lenient.self, from: json).period, "lunar-fortnight")

        // All three declared periods still decode, so leniency has cost nothing.
        for period in ["calendar-month", "rolling-30d", "provider-cycle"] {
            XCTAssertNotNil(BudgetPeriod(rawValue: period))
        }
    }

    // MARK: - Providers

    func testProvidersMatchTheSharedFixture() throws {
        let fixtures = try Self.loadFixtures()
        XCTAssertEqual(Providers.all.map(\.id.rawValue), fixtures.providers.map(\.id))
        for fixture in fixtures.providers {
            guard let id = ProviderId(rawValue: fixture.id) else {
                return XCTFail("unknown provider \(fixture.id)")
            }
            let descriptor = Providers.descriptor(id)
            XCTAssertEqual(descriptor.label, fixture.label)
            XCTAssertEqual(descriptor.consoleURL, fixture.consoleUrl)
            XCTAssertEqual(descriptor.keyPrefix, fixture.keyPrefix)
        }
    }

    func testEveryProviderHasADescriptorAndSomewhereToGetAKey() {
        for id in ProviderId.allCases {
            let descriptor = Providers.descriptor(id)
            XCTAssertTrue(descriptor.consoleURL.hasPrefix("https://"),
                          "\(id.rawValue) needs a console link — a stranger with no key is the common case")
        }
        XCTAssertEqual(Providers.all.count, ProviderId.allCases.count)
    }
}
