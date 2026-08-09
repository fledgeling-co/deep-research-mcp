import XCTest
import AppCore
import DossierKit
import DossierRunners
@testable import DossierRunLifecycle

/// The composer's decisions, asserted without rendering anything.
final class ComposerModelTests: XCTestCase {

    // MARK: - Harness

    private func option(
        _ id: RunnerID,
        selectable: Bool = true,
        detail: String = ""
    ) -> StatusSnapshot.RunnerOption {
        let descriptor = RunnerCatalogue.descriptor(for: id)
        return StatusSnapshot.RunnerOption(
            id: id.rawValue,
            label: descriptor.label,
            modelLine: descriptor.modelLine,
            selectable: selectable,
            chipTitle: selectable ? "Signed in" : "Not installed",
            detail: selectable ? "" : (detail.isEmpty ? "`\(id.rawValue)` is not on PATH" : detail),
            tone: selectable ? .ok : .neutral
        )
    }

    private func snapshot(
        runners: [StatusSnapshot.RunnerOption] = [],
        devices: [StatusSnapshot.Device] = [],
        budgets: [StatusSnapshot.Budget] = [],
        machineName: String = "Studio Mac"
    ) -> StatusSnapshot {
        StatusSnapshot(
            machine: .init(id: "m1", name: machineName, keyed: true),
            budgets: budgets,
            fleet: .init(devices: devices),
            runners: runners
        )
    }

    private var everyRunnerReady: [StatusSnapshot.RunnerOption] {
        RunnerCatalogue.all.map { option($0.id) }
    }

    // MARK: - The payload

    /// Four keys, and the set is asserted rather than the presence of each, so a
    /// FIFTH key fails here. The key that must never appear is money (§3.2).
    func testThePayloadCarriesExactlyFourChoicesAndNoMoney() throws {
        let model = ComposerModel(
            snapshot: snapshot(runners: everyRunnerReady),
            question: "  What do vector database vendors claim about memory?  ",
            runnerId: RunnerID.claudeSonnet.rawValue,
            tier: .max
        )
        let payload = try XCTUnwrap(model.payload)

        XCTAssertEqual(Set(payload.keys), ["question", "runner", "tier", "targetId"])
        XCTAssertEqual(payload["question"], "What do vector database vendors claim about memory?")
        XCTAssertEqual(payload["runner"], "claudeSonnet")
        XCTAssertEqual(payload["tier"], "max")
        XCTAssertEqual(payload["targetId"], IntentPayload.thisMachine)

        for key in payload.keys {
            let lowered = key.lowercased()
            XCTAssertFalse(lowered.contains("cent"), "\(key) names money")
            XCTAssertFalse(lowered.contains("cost"), "\(key) names money")
            XCTAssertFalse(lowered.contains("estimate"), "\(key) names money")
        }
    }

    func testAQuestionIsBoundedWhereTheContractBoundsIt() throws {
        let model = ComposerModel(
            snapshot: snapshot(runners: everyRunnerReady),
            question: String(repeating: "x", count: IntentPayload.maximumQuestionLength + 500)
        )
        let payload = try XCTUnwrap(model.payload)
        XCTAssertEqual(payload["question"]?.count, IntentPayload.maximumQuestionLength)
    }

    func testTheTierDefaultsToFastLikeTheContractsSchema() throws {
        let model = ComposerModel(snapshot: snapshot(runners: everyRunnerReady), question: "q")
        XCTAssertEqual(try XCTUnwrap(model.payload)["tier"], "fast")
    }

    // MARK: - Whether Start can be pressed

    func testStartIsBlockedOnAnEmptyOrWhitespaceQuestion() {
        for question in ["", "   ", "\n\t "] {
            let model = ComposerModel(snapshot: snapshot(runners: everyRunnerReady), question: question)
            XCTAssertFalse(model.canStart, "\(question.debugDescription)")
            XCTAssertNil(model.payload)
            XCTAssertEqual(model.startBlockedReason, "Type a question first.")
        }
    }

    func testStartIsBlockedWhenNoRunnerOnThisMacCanRun() {
        let model = ComposerModel(
            snapshot: snapshot(runners: RunnerCatalogue.all.map { option($0.id, selectable: false) }),
            question: "a real question"
        )
        XCTAssertFalse(model.canStart)
        XCTAssertEqual(
            model.startBlockedReason,
            "No runner on this Mac can start a run. Sign in to a CLI, or add a Vercel key."
        )
    }

    /// Nothing has been probed yet is not the same claim as nothing can run, and
    /// saying the second when the first is true tells somebody their machine is
    /// broken.
    func testAnUnprobedMacSaysSoRatherThanClaimingNothingWorks() {
        let model = ComposerModel(snapshot: snapshot(), question: "a real question")
        XCTAssertFalse(model.canStart)
        XCTAssertEqual(
            model.startBlockedReason,
            "This Mac has not checked which engines are installed yet."
        )
    }

    /// A person chose an engine. Quietly starting a different one is the shape
    /// `RunnerGuard` exists to refuse, and it must not be reintroduced by a
    /// convenience fallback in the picker.
    func testARequestedRunnerThatCannotRunDoesNotSilentlyFallBackToAnother() {
        let model = ComposerModel(
            snapshot: snapshot(runners: [
                option(.claudeOpus, selectable: true),
                option(.codex, selectable: false),
            ]),
            question: "a real question",
            runnerId: RunnerID.codex.rawValue
        )
        XCTAssertNil(model.resolvedRunnerId)
        XCTAssertFalse(model.canStart)
        XCTAssertEqual(model.startBlockedReason, "That runner cannot be started right now. Choose another.")
    }

    func testWithNoExplicitChoiceTheFirstUsableRowIsUsed() {
        let model = ComposerModel(
            snapshot: snapshot(runners: [
                option(.claudeOpus, selectable: false),
                option(.claudeSonnet, selectable: true),
            ]),
            question: "a real question"
        )
        XCTAssertEqual(model.resolvedRunnerId, RunnerID.claudeSonnet.rawValue)
        XCTAssertTrue(model.canStart)
    }

    // MARK: - Run on

    func testThisMacIsAlwaysAnOptionAndCarriesItsOwnName() {
        let model = ComposerModel(snapshot: snapshot(machineName: "Loft MacBook Pro"))
        let first = model.targets.first
        XCTAssertEqual(first?.id, IntentPayload.thisMachine)
        XCTAssertEqual(first?.name, "Loft MacBook Pro — this machine")
        XCTAssertEqual(first?.selectable, true)
        XCTAssertEqual(first?.reason, "")
    }

    /// Dimmed, never hidden — and every disabled row states why.
    func testEveryPairedMachineIsShownDisabledWithAStatedReason() throws {
        let model = ComposerModel(snapshot: snapshot(devices: [
            .init(id: "d1", name: "Loft MacBook Pro", reachability: .reachable, detail: "2 keys"),
            .init(id: "d2", name: "Old Mac mini", reachability: .unreachable, detail: "last seen 3 days ago"),
        ]))

        XCTAssertEqual(model.targets.count, 3, "nothing is filtered out")
        for row in model.targets.dropFirst() {
            XCTAssertFalse(row.selectable, row.name)
            XCTAssertTrue(row.dimmed, row.name)
            XCTAssertEqual(row.reason, ComposerModel.remoteTargetReason)
        }
        XCTAssertFalse(ComposerModel.remoteTargetReason.contains("DOS-"), "no ticket names at a user")
    }

    /// A target that cannot take work cannot be smuggled into the payload by
    /// selecting it — the resolution falls back to this Mac, which is the only
    /// thing this dispatcher can honour.
    func testAnUnselectableTargetCannotReachThePayload() throws {
        let model = ComposerModel(
            snapshot: snapshot(
                runners: everyRunnerReady,
                devices: [.init(id: "d1", name: "Loft MacBook Pro", reachability: .reachable, detail: "")]
            ),
            question: "a real question",
            targetId: "d1"
        )
        XCTAssertEqual(try XCTUnwrap(model.payload)["targetId"], IntentPayload.thisMachine)
    }

    // MARK: - Before you spend

    func testTheBandFollowsTheSelectedRunnersBilling() {
        let subscription = ComposerModel(
            snapshot: snapshot(runners: everyRunnerReady),
            question: "q", runnerId: RunnerID.claudeOpus.rawValue
        )
        XCTAssertEqual(subscription.estimate, .free)

        let metered = ComposerModel(
            snapshot: snapshot(runners: everyRunnerReady),
            question: "q", runnerId: RunnerID.vercelAISDK.rawValue
        )
        XCTAssertNotEqual(metered.estimate, .free)
    }

    func testChangingTheDepthChangesTheBandForAMeteredRunner() {
        func band(_ tier: RunTier) -> AppCore.CostBand? {
            ComposerModel(
                snapshot: snapshot(runners: everyRunnerReady),
                question: "q", runnerId: RunnerID.vercelAISDK.rawValue, tier: tier
            ).estimate
        }
        XCTAssertNotEqual(band(.fast), band(.max))
    }

    func testTheNoteIsTheRunnersOwnDatedBillingNote() {
        let model = ComposerModel(
            snapshot: snapshot(runners: everyRunnerReady),
            question: "q", runnerId: RunnerID.codex.rawValue
        )
        XCTAssertEqual(model.estimateNote, RunnerCatalogue.codex.billingNote)
    }

    /// A subscription CLI spends no key, so a remaining-budget line beside it
    /// would be a number about a different pocket.
    func testNoBudgetLineIsShownForASubscriptionRunner() {
        let model = ComposerModel(
            snapshot: snapshot(
                runners: everyRunnerReady,
                budgets: [.init(id: "v", provider: "Vercel", spent: 5, limit: 25, period: "Aug")]
            ),
            question: "q", runnerId: RunnerID.claudeOpus.rawValue
        )
        XCTAssertNil(model.budgetRemaining)
    }

    func testAMeteredRunnerShowsTheBudgetForItsOwnProvider() {
        let model = ComposerModel(
            snapshot: snapshot(
                runners: everyRunnerReady,
                budgets: [
                    .init(id: "g", provider: "Gemini", spent: 6, limit: 25, period: "Aug"),
                    .init(id: "v", provider: "Vercel", spent: 5, limit: 20, period: "Aug"),
                ]
            ),
            question: "q", runnerId: RunnerID.vercelAISDK.rawValue
        )
        XCTAssertEqual(model.budgetRemaining?.id, "v")
    }

    /// Omitted rather than filled with the nearest number: showing somebody
    /// else's remaining balance under this run's estimate is worse than showing
    /// no row.
    func testNoBudgetLineWhenNothingMatchesTheRunnersProvider() {
        let model = ComposerModel(
            snapshot: snapshot(
                runners: everyRunnerReady,
                budgets: [.init(id: "g", provider: "Gemini", spent: 6, limit: 25, period: "Aug")]
            ),
            question: "q", runnerId: RunnerID.vercelAISDK.rawValue
        )
        XCTAssertNil(model.budgetRemaining)
    }

    /// The regression this row was written for.
    ///
    /// `Providers.descriptor(.vercel).label` is **"Vercel AI Gateway"** — the name
    /// the budget vocabulary actually uses — and the old substring match tested
    /// `"vercel ai sdk"` against it in both directions. Neither contains the
    /// other, so the one number a person checks before spending was absent for
    /// the only metered runner in the catalogue.
    ///
    /// The suite did not catch it because every fixture said `"Vercel"`, which
    /// the substring test does match. A fixture written to the implementation
    /// rather than to the real vocabulary agrees with the bug.
    func testTheMeteredRunnerFindsABudgetNamedAsProvidersNamesIt() {
        let model = ComposerModel(
            snapshot: snapshot(
                runners: everyRunnerReady,
                budgets: [
                    .init(
                        id: "v",
                        provider: Providers.descriptor(.vercel).label,
                        spent: 5, limit: 20, period: "Aug"
                    ),
                ]
            ),
            question: "q", runnerId: RunnerID.vercelAISDK.rawValue
        )
        XCTAssertEqual(model.budgetRemaining?.id, "v")
    }

    /// Structural: the switch is total, so a runner added later cannot draw on
    /// no budget by omission — it stops the build instead.
    func testOnlyTheMeteredRunnerDrawsOnAProviderKey() {
        for runner in RunnerID.allCases {
            let provider = RunnerFunding.provider(for: runner)
            if runner == .vercelAISDK {
                XCTAssertEqual(provider, .vercel, "\(runner.rawValue)")
            } else {
                XCTAssertNil(provider, "\(runner.rawValue) spends a subscription, not a key")
            }
        }
    }

    /// Structural: the type the card renders has no member that yields one
    /// figure, so no call site can harden the band into a quote.
    func testNothingOnThisScreenCanProduceASingleFigure() {
        let model = ComposerModel(
            snapshot: snapshot(runners: everyRunnerReady),
            question: "q", runnerId: RunnerID.vercelAISDK.rawValue, tier: .max
        )
        let formatted = model.estimate?.formatted ?? ""
        XCTAssertTrue(formatted.contains("–"), formatted)
    }

    // MARK: - The accent budget

    func testTheScreenSpendsExactlyOneFilledRed() {
        let budget = ComposerModel.accentBudget
        XCTAssertEqual(budget.filledRedMoments, ["Start research"])
        XCTAssertTrue(budget.isWithinBudget)
        XCTAssertTrue(budget.isFullySpent)
    }

    /// The picker claims none of it, which is why its selection mark is ink.
    /// Asserted together so the two cannot both claim the one red.
    func testThePickerAndTheScreenTogetherSpendOneRed() {
        var combined = AccentBudget()
        for element in ComposerModel.accentBudget.filledRedMoments { combined.declareFilledRed(element) }
        XCTAssertTrue(combined.isWithinBudget)
        XCTAssertEqual(combined.filledRedMoments.count, 1)
    }

    // MARK: - Nothing is filtered

    func testEveryProbedRunnerReachesTheScreenIncludingTheUnusableOnes() {
        let runners = [option(.claudeOpus), option(.eve, selectable: false)]
        let model = ComposerModel(snapshot: snapshot(runners: runners))
        XCTAssertEqual(model.runners.count, 2)
        XCTAssertEqual(model.runners.map(\.id), runners.map(\.id))
    }
}
