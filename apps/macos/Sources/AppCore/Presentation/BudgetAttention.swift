import Foundation

/// The attention row a breached budget produces.
///
/// ## Why this exists
///
/// `StatusSnapshot.needsAttention` counts a breached budget, so a breach grows
/// the menu bar's dot. Nothing produced a row for it, and `PopoverView` hides the
/// whole attention section when the list is empty — so the dot lit and the list
/// that the mock calls *"the only place that says what"* stayed hidden.
///
/// The `.budget` kind was not missing. `AttentionRow.title(for:)` has answered
/// `"A budget needs attention"` since it was written and no value ever reached
/// it. What was missing is this: the producer.
///
/// ## This is not a second opinion about a budget
///
/// `StatusProjection` passes budgets straight through precisely so that nothing
/// there can form one. This type holds to that: it reads
/// `BudgetPresentation.resolve`'s verdict through `budget.presentation.tone` and
/// contains no threshold, no comparison and no arithmetic of its own. There is
/// exactly one thing in this app that decides what "breached" means, and this is
/// not it.
///
/// ## Breach only, deliberately
///
/// DESIGN.md §7 says warn on approach, and the Keys screen already draws an
/// `87% used` chip at the warning tone. A row here is a different claim: it
/// lights the **menu bar**, and firing at 80% would make the dot appear where
/// nothing currently makes it appear, on every installation with a budget. That
/// is a product decision rather than a wiring job, so this fires on `.breached`
/// and nothing else — exactly matching the `needsAttention` clause it closes.
public enum BudgetAttention {

    /// One row per breached budget, in the order the budgets arrived.
    public static func rows(for budgets: [StatusSnapshot.Budget]) -> [StatusSnapshot.Attention] {
        budgets
            .filter { $0.presentation.tone == .breached }
            .map { budget in
                StatusSnapshot.Attention(
                    // Keyed on the budget rather than on its position, so the row
                    // is stable across ticks as budgets come and go, and cannot
                    // collide with `HostNotices`' `refusal-N` / `suppressed-N` or
                    // `RunProjection`'s `<runId>-question`.
                    id: "budget-\(budget.id)",
                    kind: .budget,
                    message: message(for: budget)
                )
            }
    }

    /// Names the provider, what it has spent, its ceiling and the period.
    ///
    /// These are **settled ledger amounts**, not a cost estimate. The
    /// estimate-band rule governs what a run *will* cost — where a single number
    /// would be a quote the product cannot honour — and nothing here reads
    /// `costLow` or `costHigh`. What a key has already spent is a fact, and
    /// stating it to the cent is the point.
    static func message(for budget: StatusSnapshot.Budget) -> String {
        let spent = PopoverModel.money(budget.spent)
        let limit = PopoverModel.money(budget.limit)
        return "\(budget.provider) has spent \(spent) of its \(limit) ceiling for \(budget.period)."
    }
}
