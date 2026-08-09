# plan-DOS-spend-commit

**Spec:** `docs/specs/spec-DOS-spend-commit.md` · **Tier:** Standard
**Branch:** `feature/DOS-spend-commit` · **Base:** `ai/monorepo-and-design-contract`
**Surface:** `apps/macos` only. `packages/mcp` untouched; `apps/api` untouched.

Seven slices, each independently green and committed as it lands. Ordered so the
seam exists before its caller and the caller exists before its wiring.

---

## S1 — `RunnerFunding`: which budget a runner draws on

**New** `Sources/DossierRunLifecycle/Spend/RunnerFunding.swift`.

`provider(for: RunnerID) -> ProviderId?` as a total switch. `vercelAISDK` →
`.vercel`; every CLI → `nil`. Lives here because `DossierRunLifecycle` is the only
module importing both `DossierRunners` and `DossierKit`.

**Edit** `Host/ComposerModel.swift` — `budgetRemaining` matches on the mapped
provider id instead of a label substring. It already lives in
`DossierRunLifecycle` and already imports all three modules, so it calls
`RunnerFunding` directly and no signature changes.

*Verify:* the Vercel row now finds its budget; a CLI row still finds none.

## S2 — the tier reaches the record

**Edit** `RunJournal.swift` — `RunEvent.RunMeta.tier: String?` (Optional, so old
journals decode). **Edit** `RunEngine.StartRequest` — `tier: RunTier`. **Edit**
`StartRequestFactory` — pass the tier it already parses. **Edit** `RunRecord` —
replay it into `RunRecord.tier: RunTier?`.

*Verify:* a journal written without the key still replays; a new run carries it.

## S3 — the engine's spend vocabulary

**Edit** `RunJournal.swift` — `RunEvent.Kind.spendReleased`. (Unknown kinds already
decode to `.memberProgress`, so an older build reading a newer journal degrades
rather than throwing.)

**Edit** `RunRecord.swift`:
- `Member.committedCents: Int` — the member's **open** reservation, `+` on
  `spendCommitted`, `−` on `spendReleased`.
- `Member.everDispatched: Bool` — set by `memberDispatched`. The settlement
  discriminator.
- `Member.spendCommitted` latches on a **non-zero** commitment only (spec §3.5),
  and its doc says why. `record.committedCents` (run level) tracks the same
  arithmetic.

**Edit** `RunEngine.swift`:
- `commitSpend` returns `Cents` (the member's open reservation after the call) and
  is idempotent while one is open.
- `releaseSpend(runId:memberId:reason:) -> Cents` — appends nothing and returns
  `0` when there is no open reservation.
- `settleIfFinished` releases every member holding a reservation that never
  reached `everDispatched`, before it journals the settlement.

*Verify:* ordering, idempotence, the no-op release, and that `RunStoreTests`
(216 member-state combinations) stays green **unchanged** — a diff there would
mean recovery behaviour moved.

## S4 — `SpendAuthority`: the pre-spend decision as a value

**New** `Sources/DossierRunLifecycle/Spend/SpendAuthority.swift`.

`SpendRequest{runId, memberId, runner, tier}`,
`SpendAuthorisation{.allowed(cents:), .refused(SpendRefusal)}`,
`protocol SpendAuthorising`.

`BudgetSpendAuthority`: recomputes the band via `ResearchEstimate.cents`, resolves
the provider via `RunnerFunding`, and asks `BudgetGuard.decide` only when there is
both a provider and a standing for it. Standings arrive through a closure —
supplied, not computed, matching `RunHost`'s existing discipline.

`AlwaysAllow` default so every existing dispatcher test keeps running with no
money in it.

## S5 — the caller

**Edit** `Spawn/RunDispatcher.swift`. After `RunnerGuard` accepts and before
`spawn`:

- `.refused` → journal the refusal's own sentence and fail the member
  `.permanent` through the existing `refuse(...)` path. Nothing spawns.
- `.allowed(cents)` → `engine.commitSpend(...)`, then `spawn`.
- `spawner.spawn` throws → `engine.releaseSpend(...)` before the existing
  `failed(...)`, because no child ever existed.

Its class doc gains the reason it may now touch money: it asks an injected
authority and still decides nothing.

## S6 — `SpendLedger`: the debit

**New** `Sources/DossierRunLifecycle/Spend/SpendLedger.swift`.

`standings(records:limits:now:zone:) -> [ProviderStanding]` — per provider, an
open reservation counts **committed** while the run is live and **settled** once
it has finished. Window from `BudgetPeriods.window(.calendarMonth,…)`, filtered on
the commitment's own timestamp rather than the run's start.

Plus `budgets(...) -> [StatusSnapshot.Budget]` so the figures reach the status
file the Keys & budgets card reads.

## S7 — wiring

**Edit** `Host/RunHost.swift` — construct the authority from supplied limits +
the ledger's standings, and publish budgets composed the same way. Limits stay a
supplied closure defaulting to empty: this feature reports spend, it does not
invent a ceiling.

---

## Gates

`swift build`, `swift test --package-path apps/macos` (grep `Executed [0-9]+ tests`
— baseline **624**, 0 failures), `pnpm kit:test`, then `pnpm macos:gate` for the
xcodebuild leg `swift test` cannot reach. `git diff --stat` proving 0 lines in
`packages/mcp`. Build directory cleared before diagnosing any failure in a file
this branch did not touch.

`external-model-clis: off` — the out-of-family reviews log `codex: opted out`.
