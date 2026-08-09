import Foundation
import AppCore
import DossierKit
import DossierRunners

/// What this Mac has spent, per provider, derived from the run journals.
///
/// ## Why a projection rather than a store
///
/// A budget that is never debited refuses nothing, and the debit has to come from
/// somewhere. A separate usage file would be a second source of truth about
/// money, kept in step with the journals by remembering to — and `RunRecord` is
/// already explicit that it is *"a CACHE of the journal, never a second source of
/// truth"*. The journals are append-only, fsynced, owned by the engine and
/// rebuilt by `recover`, so a projection over them survives every crash the
/// journal survives and cannot drift from what actually happened.
///
/// ## Committed and settled are two figures
///
/// The web mock's Spend screen states it — *"Dossier's own committed and settled
/// figures"* — and draws the in-flight row as a hairline **Committed** chip. So:
///
/// - a member's open reservation on a **live** run is `committed`
/// - the same reservation once the run has **finished** is `settled`
///
/// There is no actual to settle against. A CLI reports no token cost, so the
/// settled figure is the estimate — which is why the mock's own disclaimer says
/// *"Your provider's console is the billing record and may differ."* Inventing a
/// more precise number would be inventing a measurement.
///
/// A released reservation is neither: `RunRecord` subtracts it, so a member that
/// never ran contributes nothing to either column.
///
/// ## Limits are supplied
///
/// `RunHost` already passes budgets through from their owning feature so that
/// this half of the system cannot form a second opinion about money, and the same
/// rule holds here. This type says what was **spent**; `DOS-keys-budgets` says
/// what the **ceiling** is.
public enum SpendLedger {

    /// One period's standings, ready for `BudgetGuard`.
    ///
    /// A commitment belongs to the period in which the money moved, not the one
    /// the run started in: a run begun at 23:59 on the last of the month commits
    /// into the next, and filtering on `startedAt` would put it in the wrong
    /// window. `Member.committedAt` is the commitment's own timestamp.
    public static func standings(
        records: [RunRecord],
        limits: [BudgetLimit],
        now: Date,
        timeZone: TimeZone = .current
    ) -> [ProviderStanding] {
        let window = BudgetPeriods.window(.calendarMonth, now: now, timeZone: timeZone)
        var committed: [ProviderId: Cents] = [:]
        var settled: [ProviderId: Cents] = [:]

        for record in records {
            let finished = record.finishedAt != nil
            for member in record.members where member.committedCents > 0 {
                guard let runner = RunnerID(rawValue: member.id),
                      let provider = RunnerFunding.provider(for: runner) else { continue }
                guard isInWindow(member.committedAt, window) else { continue }

                if finished {
                    settled[provider, default: 0] += member.committedCents
                } else {
                    committed[provider, default: 0] += member.committedCents
                }
            }
        }

        let byProvider = Dictionary(limits.map { ($0.provider, $0) }, uniquingKeysWith: { first, _ in first })

        // Every provider that has either a ceiling or a figure. A provider with
        // spend and no ceiling still appears: an absent budget is an absent
        // ceiling, not a zero one, and dropping the row would hide money.
        let providers = Set(byProvider.keys)
            .union(committed.keys)
            .union(settled.keys)

        return providers.sorted { $0.rawValue < $1.rawValue }.map { provider in
            ProviderStanding(
                provider: provider,
                budget: byProvider[provider],
                settledCents: settled[provider] ?? 0,
                committedCents: committed[provider] ?? 0,
                periodResetLabel: window?.resetLabel ?? ""
            )
        }
    }

    /// The same figures as the status file's budget rows.
    ///
    /// `spent` is committed **plus** settled, which is what `BudgetPosition`
    /// itself sums and what the meter has to draw: a reservation taken ninety
    /// seconds ago is money the budget no longer has, and a card that showed only
    /// settled spend would invite a second run into a remainder that only covers
    /// one.
    ///
    /// Only providers with a ceiling get a row — a budget card with no limit is
    /// the "not set" state `KeysBudgetsModel` already draws from an absent row.
    public static func budgets(
        records: [RunRecord],
        limits: [BudgetLimit],
        now: Date,
        timeZone: TimeZone = .current
    ) -> [StatusSnapshot.Budget] {
        let window = BudgetPeriods.window(.calendarMonth, now: now, timeZone: timeZone)
        return standings(records: records, limits: limits, now: now, timeZone: timeZone)
            .compactMap { standing in
                guard let limit = standing.budget, limit.limitCents > 0 else { return nil }
                return StatusSnapshot.Budget(
                    id: standing.provider.rawValue,
                    provider: Providers.descriptor(standing.provider).label,
                    spent: Decimal(standing.settledCents + standing.committedCents) / 100,
                    limit: Decimal(limit.limitCents) / 100,
                    period: window?.label ?? ""
                )
            }
    }

    /// Half-open `[start, end)`, so a commitment on the boundary belongs to the
    /// new period and is counted exactly once.
    ///
    /// A commitment with no timestamp is one whose journal predates the field.
    /// It is counted rather than dropped: the money was real, and excluding it
    /// would understate spend — the direction that overspends.
    private static func isInWindow(_ at: Int?, _ window: PeriodWindow?) -> Bool {
        guard let window else { return true }
        guard let at else { return true }
        let moment = Date(timeIntervalSince1970: Double(at) / 1000)
        return moment >= window.start && moment < window.end
    }
}
