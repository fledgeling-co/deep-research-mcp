# DOS-budget-period-picker — one period, and two on the wire that throw

**Surface:** contract + web + macos · **Priority: P2** · Deferred by
`DOS-env-hygiene` (§9.2), `DOS-keys-budgets` (§12.5) and
`DOS-mac-unrendered-states`.

## The ask

`SELECTABLE_BUDGET_PERIODS` holds exactly one value, `'calendar-month'`. The
budget vocabulary declares two more — `rolling-30d` and `provider-cycle` — and
`periodWindow` throws `UnsupportedPeriodError` for both rather than quietly
falling back to a month, which is the right failure and a loud one.

Three specs deferred the same pair of missing halves:

- **The window arithmetic** for `rolling-30d`. `provider-cycle` needs a provider
  to tell us when its cycle turns, which no provider API here does.
- **A surface.** The Swift budget editor *states* the period rather than offering
  it, deliberately: the TypeScript comment records that widening the enum before
  a picker existed was a **reachable 500**.

## What "done" looks like

- `rolling-30d` gets real window arithmetic, in the contract, with the timezone
  handling `calendar-month` already has. A rolling window that drifts across a DST
  boundary is a budget that resets at the wrong hour.
- The picker exists on the surfaces that own a budget — the web budgets page and
  the Mac's editor — or the enum stays at one value. **Widening the enum without
  the surface is the reachable 500 this brief exists to avoid**; widening the
  surface without the arithmetic is a control that throws.
- `provider-cycle` stays unsupported and stays loud. It is on the wire because a
  provider may one day expose a cycle; inventing one from a signup date would be
  a guess presented as a billing period.
- Changing a period mid-window is defined, not discovered. What happens to spend
  already recorded is a real decision — say it in the spec.

## Read first

`packages/contract/src/budget.ts` — `SELECTABLE_BUDGET_PERIODS` at ~226,
`UnsupportedPeriodError` at ~308, and the comment at ~820 ·
`spec-DOS-keys-budgets.md` §12.5 · `spec-DOS-env-hygiene.md` §9.2 ·
`spec-DOS-mac-unrendered-states.md` §9.
