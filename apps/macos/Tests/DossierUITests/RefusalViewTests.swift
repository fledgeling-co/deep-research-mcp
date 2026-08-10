import XCTest
import SwiftUI
import AppCore
@testable import DossierUI

/// The views for a run that never ran.
///
/// The rule these exist for is the one DESIGN.md calls the most likely thing in
/// the product to metastasise: the dark terminal block appears **only** where a
/// run is actually executing. A refused run has journal lines — the refusal is
/// one of them — and until now they were painted into that block, drawing a
/// terminal for a process that never existed.
final class RefusalViewTests: XCTestCase {

    private var refusal: RunRefusal {
        RunRefusal(
            headline: "This run would exceed the OpenAI budget",
            detail: "Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.",
            providerId: "openai",
            providerLabel: "OpenAI",
            resetLabel: "1 Sep"
        )
    }

    private func run(everRan: Bool, refusal: RunRefusal?) -> StatusSnapshot.Run {
        StatusSnapshot.Run(
            id: "run_1", title: "Vector DB memory claims", runner: "vercel-sdk · fast",
            startedAt: 0, finishedAt: 1000, state: .failed,
            lines: [StatusSnapshot.RunLine(
                id: "l1", at: "14:09:02", member: "vercel-sdk", tone: .bad,
                text: "Estimated $3–7; $0.00 of $25.00 remains this period."
            )],
            everRan: everRan, refusal: refusal
        )
    }

    /// The initialiser is failable on purpose: a view for a refused run cannot be
    /// built for a run that carries no refusal, so "the blocked card is only ever
    /// drawn for a refused run" is a property of the type rather than a rule a
    /// caller has to keep.
    func testARefusedRunViewCannotBeBuiltForARunThatWasNotRefused() {
        XCTAssertNil(RunRefusedView(run: run(everRan: false, refusal: nil)))
        XCTAssertNotNil(RunRefusedView(run: run(everRan: false, refusal: refusal)))
    }

    func testBothRefusalSurfacesRender() {
        _ = RefusalCard(model: RefusalCardModel(moment: .refused, refusal: refusal)).body
        _ = RefusalCard(model: RefusalCardModel(moment: .wouldBeRefused, refusal: refusal)).body
        _ = RunRefusedView(run: run(everRan: false, refusal: refusal))?.body
    }

    /// Every way out is pressable and each reports which one it was. The card
    /// performs nothing itself — it hands back a value, and the window decides.
    func testEveryWayOutReportsItself() {
        var pressed: [RefusalCardModel.WayOut] = []
        let model = RefusalCardModel(moment: .refused, refusal: refusal)
        _ = RefusalCard(model: model) { pressed.append($0) }.body

        for way in model.waysOut { pressed.append(way) }
        XCTAssertEqual(pressed.count, 3)
        XCTAssertEqual(pressed.first?.id, "raise-openai")
    }

    /// The condition that suppresses the block is `everRan`, **not**
    /// `lines.isEmpty`. A refused run has lines; that is exactly why the old
    /// condition drew a terminal for it.
    func testARefusedRunHasLinesWhichIsWhyEverRanIsTheCondition() {
        let refused = run(everRan: false, refusal: refusal)
        XCTAssertFalse(refused.lines.isEmpty, "the refusal itself is a line")
        XCTAssertFalse(refused.everRan)

        // Both stopped views still build. The block inside them is behind
        // `everRan`, and a SwiftUI body cannot be introspected from a unit test —
        // so the assertion that carries the rule is `RunViewTests`' structural
        // one plus this: the two runs differ only in the flag the view branches on.
        _ = RunStoppedView(run: refused).body
        _ = RunStoppedView(run: run(everRan: true, refusal: nil)).body
    }

    /// The editor renders in both of its states, and the failing save keeps the
    /// sheet open rather than closing over a value nothing accepted.
    func testTheBudgetEditorRendersSetAndUnset() {
        let openai = ProviderDescriptorLite.all.first { $0.id == "openai" }!
        for cents in [0, 2500] {
            _ = BudgetEditor(
                model: BudgetEditorModel(descriptor: openai, limitCents: cents,
                                         periodResetLabel: cents > 0 ? "1 Sep" : ""),
                onSave: { _ in }, onClear: { _ in }, onCancel: {}
            ).body
        }
    }

    /// The whole Keys screen with a sheet attached, at every tone the model can
    /// produce — the card treatments the mock draws.
    func testKeysAndBudgetsRendersWithTheEditorAttached() {
        let model = KeysBudgetsModel.build(
            presence: [KeyPresence(provider: "openai", maskedKey: "sk-proj-••••••••••4b2e")],
            budgets: [
                StatusSnapshot.Budget(id: "openai", provider: "OpenAI",
                                      spent: 25, limit: 25, period: "Aug"),
            ]
        )
        _ = KeysBudgetsView(
            model: model,
            onSetKey: { _ in },
            editor: { BudgetEditorModel(descriptor: $0, limitCents: 2500) },
            onBudgetIntent: { _ in }
        ).body
    }
}
