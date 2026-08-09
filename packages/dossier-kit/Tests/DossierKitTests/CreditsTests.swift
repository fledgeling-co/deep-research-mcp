import XCTest
@testable import DossierKit

/// The Swift credits must be the TypeScript credits.
///
/// One account's Credits panel has to read the same on the Mac and on the web,
/// and "the same" is a claim only a shared fixture table can hold up. This file
/// reads `packages/contract/src/credits.fixtures.json` — the same file
/// `credits.test.ts` reads — so editing either implementation alone fails here.
/// It is the mechanism that caught a real 86-vs-87 percentage divergence in
/// `DOS-keys-budgets`.
final class CreditsParityTests: XCTestCase {

    // MARK: - The shared fixture table

    private struct Fixtures: Decodable {
        struct BalanceCase: Decodable {
            let name: String
            let ledger: CreditLedger
            let balanceCents: Int
            let committedCents: Int
            let availableCents: Int
            let balanceText: String
            let runsEstimate: String
        }
        struct Standing: Decodable {
            let provider: String
            let keyState: KeyStorageState
            let limitCents: Int?
            let settledCents: Int
            let committedCents: Int
        }
        struct FundingCase: Decodable {
            let name: String
            /// **This field was not decoded here until `DOS-key-vault`**, which
            /// is precisely how the mirror drifted: the Swift side could not
            /// see the column that decides the answer, so every row it checked
            /// happened to agree by coincidence.
            let execution: RunExecution
            let requested: [String]
            let entitled: Bool
            let creditAvailableCents: Int
            let creditCommittedCents: Int
            let standings: [Standing]
            let ok: Bool
            let sources: [String: String]?
            let refusalMessage: String?
        }
        let balances: [BalanceCase]
        let funding: [FundingCase]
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
            contentsOf: repoRoot.appendingPathComponent("packages/contract/src/credits.fixtures.json")
        )
        return try JSONDecoder().decode(Fixtures.self, from: data)
    }

    func testFixtureFileIsReachable() throws {
        // Asserted separately: if the file cannot be read, every parity test
        // below throws and the failure reads as many broken rules rather than
        // one missing path.
        let fixtures = try Self.loadFixtures()
        XCTAssertFalse(fixtures.balances.isEmpty)
        XCTAssertFalse(fixtures.funding.isEmpty)
    }

    // MARK: - The balance and the band

    func testBalancesMatchTheContract() throws {
        for row in try Self.loadFixtures().balances {
            let balance = CreditBalance.of(row.ledger)
            XCTAssertEqual(balance.balanceCents, row.balanceCents, row.name)
            XCTAssertEqual(balance.committedCents, row.committedCents, row.name)
            XCTAssertEqual(balance.availableCents, row.availableCents, row.name)
            XCTAssertEqual(Money.format(balance.availableCents, .exact), row.balanceText, row.name)
            XCTAssertEqual(Credits.runsEstimate(balance.availableCents), row.runsEstimate, row.name)
        }
    }

    func testAnAvailableBalanceIsNeverNegative() {
        let position = CreditBalance.of(
            CreditLedger(grantedCents: 0, settledCents: 900, committedCents: 900)
        )
        XCTAssertEqual(position.balanceCents, 0)
        XCTAssertEqual(position.availableCents, 0)
    }

    func testTheBandIsDerivedFromTheSameTierEstimatesTheComposerShows() {
        XCTAssertEqual(Credits.tierEstimates[.fast]?.lowUsd, 1)
        XCTAssertEqual(Credits.tierEstimates[.fast]?.highUsd, 3)
        XCTAssertEqual(Credits.tierEstimates[.max]?.lowUsd, 3)
        XCTAssertEqual(Credits.tierEstimates[.max]?.highUsd, 7)
    }

    // MARK: - The gate

    func testTheGateAlwaysCarriesAReason() throws {
        // `unavailableReason` is optional on the wire, and a nil rendered into
        // the card IS the unexplained gate the brief forbids.
        let ledger = CreditLedger(grantedCents: 5_000, settledCents: 2_520, committedCents: 0)
        for reason in [nil, "", "   "] as [String?] {
            let view = CreditsView.of(entitled: false, unavailableReason: reason, ledger: ledger)
            guard case let .notSubscribed(gated) = view else {
                return XCTFail("expected the gated case")
            }
            XCTAssertEqual(gated.reason, CreditsText.gateReason)
            XCTAssertFalse(gated.reason.trimmingCharacters(in: .whitespaces).isEmpty)
        }
    }

    func testTheGateCarriesTheEntitlementsOwnReasonWhenItHasOne() {
        let view = CreditsView.of(
            entitled: false,
            unavailableReason: "Your subscription lapsed on 3 August.",
            ledger: CreditLedger(grantedCents: 0, settledCents: 0, committedCents: 0)
        )
        guard case let .notSubscribed(gated) = view else { return XCTFail("expected the gated case") }
        XCTAssertEqual(gated.reason, "Your subscription lapsed on 3 August.")
    }

    func testTheGatedCaseDisclosesBothPricesAndOneAction() {
        let view = CreditsView.of(
            entitled: false,
            unavailableReason: nil,
            ledger: CreditLedger(grantedCents: 0, settledCents: 0, committedCents: 0)
        )
        guard case let .notSubscribed(gated) = view else { return XCTFail("expected the gated case") }
        XCTAssertEqual(gated.plans.map(\.price), ["$12 / mo", "$13.80 / mo"])
        XCTAssertEqual(gated.action, CreditsText.seePlans)
        XCTAssertEqual(gated.appleNote, CreditsText.appleCutNote)
    }

    func testAnEntitledViewCarriesTheBalanceTheBandAndTheSpendRule() {
        let view = CreditsView.of(
            entitled: true,
            unavailableReason: nil,
            ledger: CreditLedger(grantedCents: 5_000, settledCents: 2_520, committedCents: 0)
        )
        guard case let .entitled(open) = view else { return XCTFail("expected the entitled case") }
        XCTAssertEqual(open.balanceText, "$24.80")
        XCTAssertEqual(open.runsEstimate, "≈ 8–24 fast runs, or 3–8 max runs")
        XCTAssertEqual(open.spendRule, CreditsText.spendRule)
        XCTAssertEqual(open.termsNote, CreditsText.termsNote)
    }

    func testBothCasesRoundTripTheWire() throws {
        let ledger = CreditLedger(grantedCents: 5_000, settledCents: 2_520, committedCents: 0)
        for entitled in [true, false] {
            let view = CreditsView.of(entitled: entitled, unavailableReason: nil, ledger: ledger)
            let data = try JSONEncoder().encode(view)
            XCTAssertEqual(try JSONDecoder().decode(CreditsView.self, from: data), view)
        }
    }

    func testTheWireAccessDiscriminantMatchesTheContractsSpelling() throws {
        let view = CreditsView.of(
            entitled: false, unavailableReason: nil,
            ledger: CreditLedger(grantedCents: 0, settledCents: 0, committedCents: 0)
        )
        let json = String(data: try JSONEncoder().encode(view), encoding: .utf8) ?? ""
        // `not-subscribed`, hyphenated, exactly as `creditsViewSchema` writes it.
        XCTAssertTrue(json.contains("\"not-subscribed\""), json)
    }

    // MARK: - The accent budget

    func testTheTopUpsSpendExactlyOneRedFill() {
        XCTAssertTrue(Credits.spendsExactlyOneFill(Credits.topUpOptions))
        XCTAssertEqual(Credits.topUpOptions.last?.label, "+ $100")
        XCTAssertEqual(Credits.topUpOptions.last?.emphasis, .primary)
    }

    func testTheCheckCanActuallyFail() {
        // The negative control. A check that cannot report the defect it exists
        // to find is not a check — a lesson this repo has already paid for.
        let allFilled = Credits.topUpOptions.map {
            TopUpOption(cents: $0.cents, label: $0.label, emphasis: .primary)
        }
        XCTAssertFalse(Credits.spendsExactlyOneFill(allFilled))
        XCTAssertFalse(Credits.spendsExactlyOneFill([]))
    }

    func testOnlyOfferedAmountsAreTopUpAmounts() {
        XCTAssertTrue(Credits.isTopUpAmount(2_500))
        XCTAssertFalse(Credits.isTopUpAmount(2_501))
    }

    // MARK: - Routing

    func testTheRoutingRuleNeedsAllThreeConditions() {
        XCTAssertEqual(Funding.source(for: .absent, execution: .cloud, entitled: true), .credits)
        XCTAssertEqual(Funding.source(for: .heldInCloud, execution: .cloud, entitled: true), .key)

        // The free user on their own Mac. `keyState` is what the cloud was told,
        // not what exists, and routing them to credits would refuse every
        // free-tier run for lack of a balance they were never eligible for.
        XCTAssertEqual(Funding.source(for: .absent, execution: .cloud, entitled: false), .key)
        XCTAssertEqual(Funding.source(for: .heldLocally, execution: .local, entitled: false), .key)
    }

    /// The case that was wrong here and right in TypeScript.
    func testALocalRunByAnEntitledAccountSpendsTheUsersOwnMoney() {
        // Before `DOS-key-vault` this mirror took no execution and answered
        // `.credits` — our money, for a job running on the user's own Mac,
        // against a key we may never have been told about.
        XCTAssertEqual(Funding.source(for: .absent, execution: .local, entitled: true), .key)
    }

    func testOnlyAVaultedKeyIsReachableFromTheCloud() {
        for state in KeyStorageState.allCases {
            XCTAssertTrue(Funding.isReachable(state, from: .local), "\(state) locally")
        }
        XCTAssertTrue(Funding.isReachable(.heldInCloud, from: .cloud))
        // A Keychain on a Mac the sandbox is not, and a box sealed with a
        // passphrase the server does not have.
        XCTAssertFalse(Funding.isReachable(.heldLocally, from: .cloud))
        XCTAssertFalse(Funding.isReachable(.synced, from: .cloud))
        XCTAssertFalse(Funding.isReachable(.absent, from: .cloud))
    }

    func testStrandedIsAKeyThatExistsAndCannotBeReached() {
        XCTAssertTrue(Funding.isStranded(.heldLocally, from: .cloud))
        XCTAssertTrue(Funding.isStranded(.synced, from: .cloud))
        // `absent` is not stranded — there is nothing to strand, and that case
        // belongs to credits or to the gate.
        XCTAssertFalse(Funding.isStranded(.absent, from: .cloud))
        XCTAssertFalse(Funding.isStranded(.heldInCloud, from: .cloud))
        for state in KeyStorageState.allCases {
            XCTAssertFalse(Funding.isStranded(state, from: .local), "\(state) locally")
        }
    }

    func testTheLabelsNeverLetSealedAndHeldReadAlike() {
        XCTAssertNotEqual(
            KeyStorageState.synced.locationLabel,
            KeyStorageState.heldInCloud.locationLabel
        )
        XCTAssertTrue(KeyStorageState.heldInCloud.locationLabel.contains("we can read it"))
        XCTAssertTrue(KeyStorageState.synced.locationLabel.contains("cannot read it"))
    }

    func testStrongestPicksTheMostConsequentialPlaceMoneyCanBeSpentFrom() {
        XCTAssertEqual(KeyStorageState.strongest(.heldLocally, .heldInCloud), .heldInCloud)
        XCTAssertEqual(KeyStorageState.strongest(.synced, .heldInCloud), .heldInCloud)
        XCTAssertEqual(KeyStorageState.strongest(.heldLocally, .synced), .synced)
        XCTAssertEqual(KeyStorageState.strongest(), .absent)
        // Order-independent, so two call sites cannot disagree.
        for a in KeyStorageState.allCases {
            for b in KeyStorageState.allCases {
                XCTAssertEqual(KeyStorageState.strongest(a, b), KeyStorageState.strongest(b, a))
            }
        }
    }

    func testEveryFundingFixtureRoutesAsTheContractDoes() throws {
        // Swift holds the routing rule, not the budget arithmetic — the Mac
        // reaches `decideSpend` through `Budget` and this asserts the half this
        // file owns: which money each provider draws on.
        for row in try Self.loadFixtures().funding {
            guard let sources = row.sources else { continue }
            for standing in row.standings {
                guard let expected = sources[standing.provider] else { continue }
                XCTAssertEqual(
                    Funding.source(
                        for: standing.keyState,
                        execution: row.execution,
                        entitled: row.entitled
                    ).rawValue,
                    expected,
                    "\(row.name) · \(standing.provider)"
                )
            }
        }
    }

    func testTheShortfallSentenceIsTheContractsOwn() throws {
        let fixtures = try Self.loadFixtures()
        guard let row = fixtures.funding.first(where: { $0.name.hasPrefix("credits short") }),
              let expected = row.refusalMessage else {
            return XCTFail("the shortfall fixture is missing")
        }
        XCTAssertEqual(
            Funding.refusalMessage(
                estimateLowCents: 300,
                estimateHighCents: 700,
                availableCents: row.creditAvailableCents,
                committedCents: row.creditCommittedCents
            ),
            expected,
            row.name
        )
    }

    func testTheShortfallSentenceOmitsTheCommittedClauseWhenNothingIsInFlight() throws {
        let fixtures = try Self.loadFixtures()
        guard let row = fixtures.funding.first(where: { $0.name.hasPrefix("three unkeyed") }),
              let expected = row.refusalMessage else {
            return XCTFail("the aggregate fixture is missing")
        }
        XCTAssertEqual(
            Funding.refusalMessage(
                estimateLowCents: 300,
                estimateHighCents: 700,
                availableCents: row.creditAvailableCents,
                committedCents: row.creditCommittedCents
            ),
            expected,
            row.name
        )
    }

    // MARK: - The sentences

    func testTheStatedSentencesAreTheContractsOwn() {
        // Byte-identical with `credits.ts`. Two clients must not tell one user
        // two different things about why they cannot buy credits.
        XCTAssertEqual(
            CreditsText.gateReason,
            "Credits need a cloud subscription, because they spend our provider accounts rather than yours."
        )
        XCTAssertEqual(
            CreditsText.spendRule,
            "Credits are spent only when no key of yours covers the run."
        )
        XCTAssertEqual(
            CreditsText.termsNote,
            "Credits do not expire. They are not refundable once bought — they buy provider capacity we pay for."
        )
    }
}
