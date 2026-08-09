# plan-DOS-mac-unrendered-states

**Spec:** `docs/specs/spec-DOS-mac-unrendered-states.md` · **Branch:**
`feature/DOS-mac-unrendered-states` · **Worktree:**
`.worktrees/DOS-mac-unrendered-states`

Six slices, each committed as it goes green. Ordered so the producer lands before
anything that renders what it produces — the whole point of the item is that the
states were unreachable, and a renderer built first would be tested against a
fixture rather than against the product.

---

## Slice 1 — the mock, committed alone

Three surfaces the mock does not draw and this feature needs.

- `#budget` — the sheet behind `Set a budget` / `Edit budget` / `Raise limit`.
  Amount field, the stated period, a warn-threshold control, Save (ink-filled,
  **not** proof) and Cancel. A `Clear this budget` text button, because zero is a
  legitimate value and means *no ceiling*.
- `#blocked` gains a second card: the composer's pre-flight refusal, drawn beside
  a disabled `Start research`. Same treatment, different state.
- `#attention` — the popover with an attention list: a refused request and a
  suppressed report, each one line, no dark block anywhere.

The run-refusal card's three ways out become *Raise the limit · Choose a different
runner · Wait until 1 Sep* (spec D8), with a note in the section saying why the
middle one differs from the panel wording.

## Slice 2 — the producer

The keystone. Nothing renders yet.

1. `packages/dossier-kit/.../Budget.swift`: extract
   `BudgetGuard.headline(for: [SpendRefusal]) -> String` and have `decide` call
   it. No behaviour change; one producer of the sentence.
2. `AppCore/State/ShellPaths.swift`: `budgetsFile` → `~/.dossier/budgets.json`.
3. `AppCore/State/IntentWriter.swift`: `IntentPayload` gains `limitCents`,
   `warnThreshold`, `period`.
4. `DossierRunLifecycle/Spend/BudgetLimitStore.swift`: `BudgetLimitRequest.parse`
   (mirroring `setBudgetRequestSchema`) plus an atomic JSON store of
   `[BudgetLimit]` keyed by provider. Clearing removes the row.
5. `IntentRouter`: route `.setBudget` → parse → store, with outcomes
   `.budgetSet(provider:)`, `.budgetCleared(provider:)`, `.refusedBudget(String)`.
   The switch stays total.
6. `Host/HostAssembly.swift`: `RunHost.budgeted(...)` — the late-bound standings
   box that lets `BudgetSpendAuthority` read through a host constructed after it,
   exactly as `RunHost.standings`' doc comment describes.
7. `AppMain/ShellStore.swift`: build the host through that factory, and build
   `KeysBudgetsModel` from `ProviderKeyStore.presence` + `snapshot.budgets` so the
   Keys section is reachable at all.

Tests: parse bounds against the contract literals, the store round trip and its
path boundary, the router's three outcomes, and an end-to-end
`intent → tick → published budget row → refused dispatch` in
`DossierRunLifecycleTests`.

## Slice 3 — the refusal as a value

1. `RunRefusal` (Codable, Equatable) in `DossierRunLifecycle`.
2. `RunEvent.refusal` — optional, so old journals replay; written on the
   `memberFailed` event that already carries the refusal sentence.
3. `RunEngine.failed(... refusal:)` and `RunDispatcher.refuse(... refusal:)`;
   `BudgetSpendAuthority` supplies the headline through `BudgetGuard.headline`.
4. Replay sets `RunRecord.refusal`.
5. `StatusSnapshot.Run.refusal` — optional, `decodeIfPresent`.
6. `RunProjection.run` populates it only when the run carries a refusal **and** no
   member `everDispatched`.

Tests: replay of a journal with and without the field; the `everDispatched`
discrimination both ways; the dispatcher's refusal carrying the provider through.

## Slice 4 — the renderers

1. `AppCore/Presentation/RefusalCardModel.swift` — chip, headline, detail, the
   three ways out as values, `raiseLimitProvider`, and an `AccentBudget`
   declaring **zero** filled red.
2. `DossierUI/Runs/RefusalCard.swift` — the card; `RunRefusedView` wrapping it for
   a run. No `lines`, no header, no block.
3. `ComposerModel.spendRefusal` + `startBlockedReason`'s new last rung;
   `NewResearchView` draws the card above a disabled Start.
4. `AppCore/Presentation/BudgetEditorModel.swift` + `DossierUI/Keys/BudgetEditor.swift`
   — the sheet, producing the payload; `KeysBudgetsView` presents it.
5. `RootWindow` wires the sheet's payload into `onIntent(.setBudget, payload)` and
   selects `RunRefusedView` for a refused run.

Tests: the accent budgets, the card's content, the composer's refusal, the
editor's payload and its validation, and a `DesignRuleTests` assertion that the
refusal card declares no filled red.

## Slice 5 — the attention rows

1. `StatusSnapshot.Attention.Kind` gains `refusal`, `suppressed` and
   `unrecognised`, with `RunState`'s lenient decoder (spec D9).
2. `Host/HostNotices.swift` — the latch: suppressions recomputed per tick,
   refusals capped at five and deduplicated.
3. `RunEngine.publish(... notices:)` → `StatusWriter.compose(... notices:)`,
   appended after the runs' own attention rows.
4. `RunHost.tick` feeds the tick's refusals and suppressions in.
5. `PopoverModel.attention` rows + `PopoverView` list.

Tests: the latch's two lifetimes, the lenient decode, the publish path, and the
popover rows.

## Slice 6 — spec progress and the gates

`pnpm gate --force` asserting `0 cached`, `pnpm swift:gate` grepping
`Executed [0-9]+ tests`, `pnpm mcp:gate` only if `packages/mcp` moved (it must
not), and the `packages/mcp` 0-diff check.
