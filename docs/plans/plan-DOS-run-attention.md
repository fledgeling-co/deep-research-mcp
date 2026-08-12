# plan-DOS-run-attention — implementation plan

**Spec:** `docs/specs/spec-DOS-run-attention.md` · **Size tier:** Small
**Branch:** `feature/DOS-run-attention` · **Worktree:** `.worktrees/DOS-run-attention`
**Base:** `ai/monorepo-and-design-contract` (verified ancestor of HEAD)

Small rather than Standard: six files, one new type, one new enum case, no new
surface and no new plumbing. The row, its renderer and its seam already exist —
this attaches two producers to them and pins the property that keeps them
attached.

**Review lanes.** `codex: opted out (ORCHESTRATOR.md "Fleet policy") -> claude`
for the spec review, the plan review and the completeness critic. This fleet is
Anthropic-only; every role runs in-family and that is a correct run needing no
escalation.

---

## Slice 1 — the mock (committed `baef7aa`)

`design/mocks/html/dossier-macos-mock.html`, `#attention` frame only.

Adds the budget row and the delivery row, takes the count to 4, and rewrites the
note to state the rule the list is held to: every reason the dot can light has a
row. Both new rows carry `chip-warn`; the panel's one filled red stays
`Start research`.

Done first because the mock is authoritative on behaviour, and the wording the
producers emit is read off it rather than invented in Swift.

## Slice 2 — the `delivery` kind, and the decode proof

**`apps/macos/Sources/AppCore/State/StatusSnapshot.swift`**

Add `case delivery` to `Attention.Kind`, between `.suppressed` and
`.unrecognised`, with a doc comment saying why it is neither `.failure` nor
`.suppressed` (spec D1). `Kind.init(from:)` is untouched — it already maps
unknown raw values to `.unrecognised`, and that is the whole reason this case can
be added at all.

**`apps/macos/Sources/AppCore/Presentation/PopoverModel.swift`**

- `title(for:)` — `"A progress report did not get through"`, matching the mock.
- `chipTitle(for:)` — `"Failed"`, matching the mock.
- `isWarning(_:)` — rewritten from `kind != .suppressed` to an exhaustive
  `switch` returning `false` only for `.suppressed` (spec D3). Behaviour for
  every existing kind is unchanged; the change is that the next kind must choose.

**Tests — `AppCoreTests`**

- The compatibility test, written from the older build's point of view: a status
  JSON carrying `"kind": "delivery"` alongside a budget, a fleet and a run
  decodes with that row as `.unrecognised` and **everything else intact**. This
  is A7 and it is the test the round-6 warning exists for.
- A test that `isWarning` is a stated choice for every case of `Kind`, iterating
  `CaseIterable` so a future case cannot be added without appearing here.
  (`Kind` gains `CaseIterable` for this; it is a compile-time list, not wire
  vocabulary, so nothing about decoding changes.)
- The three `AttentionRow` statics answer for `.delivery` with the mock's exact
  strings.

**Gate:** `pnpm swift:gate`. Expect `title(for:)` and `chipTitle(for:)` to fail
to compile first — that is D3 working.

## Slice 3 — the budget producer

**`apps/macos/Sources/AppCore/Presentation/BudgetAttention.swift`** — new.

```
enum BudgetAttention {
    static func rows(for budgets: [StatusSnapshot.Budget]) -> [StatusSnapshot.Attention]
}
```

One row per budget whose `presentation.tone == .breached`. Id `"budget-\(id)"`, so
it is stable across ticks and cannot collide with `HostNotices`' `"refusal-N"` /
`"suppressed-N"` or `RunProjection`'s `"\(runId)-question"`.

The message names provider, spend, ceiling and period — the mock's sentence,
built with the same money formatting `PopoverModel` already uses for
`BudgetRow.amounts`. No threshold, no comparison, no arithmetic beyond reading
`presentation.tone`: `BudgetPresentation.resolve` is the only thing that decides
what breached means (spec D4).

**`apps/macos/Sources/DossierRunLifecycle/StatusProjection.swift`**

`compose` becomes `runRows + BudgetAttention.rows(for: budgets) + notices`, with
the existing ordering comment extended to say why budgets sit between (spec D5).

**Tests — `AppCoreTests`**

A1 (breached produces a row naming all four facts), A2 (normal and warning tones
produce none — the warning case is the one that would widen the dot's meaning if
it were wrong), A3 (no ceiling produces none: absent is not breached), and a
stable-id test across two calls.

## Slice 4 — the delivery producer

**`apps/macos/Sources/DossierRunLifecycle/Host/HostNotices.swift`**

`rows(refusals:suppressed:)` gains a `deliveryErrors:` parameter.

Delivery errors are **events**, like refusals: latched for the life of the host
process, deduplicated by message. They share the existing `maximumRefusals` cap
and the same latch, because five held notices is the budget for the popover as a
whole rather than five per channel — two channels each holding five would make
the list the log the cap exists to prevent. Emitted after the refusals and before
the suppressions (spec D5).

**`apps/macos/Sources/DossierRunLifecycle/Host/RunHost.swift`**

`tick` passes `report.progressReportErrors` into `notices.rows`. Nothing else
about the tick changes; the errors are already computed at `:219`.

The doc comment on `progressReportErrors` at `:58` — "Carried the same way
`publishError` is" — is updated, since it is no longer merely carried.

**Tests — `DossierRunLifecycleTests`**

A4 (an error reaches `attention` as `.delivery` through a real `tick`, driven by
the stub transport `RunHostProgressTests` already uses), A5 (latched across
ticks; deduplicated; capped together with refusals; a suppression still clears
when its cause does).

**Watch for:** `HostNotices.rows` gaining a parameter changes the mangled symbol
of its memberwise-adjacent call sites. If a file nobody touched fails to link,
`rm -rf apps/macos/.build` before diagnosing — this fired three times in one
round on exactly this shape of change.

## Slice 5 — the invariant

**Tests — `DossierRunLifecycleTests`**

The property, over `compose`: for a matrix of inputs — breached budget, warning
budget, absent budget, failed run, stalled run, running run, open question,
refusal, delivery error, suppression, and combinations including the all-empty
case — `snapshot.needsAttention == !snapshot.attention.isEmpty` (A6).

This is the test that fails the day a clause is added to `needsAttention` with no
producer behind it, which is the class of bug rather than the instance.

Plus A8, in `AppCoreTests`: a **decoded** snapshot with a breached budget and an
empty attention array still reports `needsAttention`. The property above is about
what `compose` builds; this one guards the older-build path the extra clauses
exist for, so the two together say the clauses are redundant for new files and
load-bearing for old ones.

**`StatusSnapshot.swift`** — `needsAttention`'s comment gains that distinction.

## Slice 6 — gates and the record

- `pnpm exec turbo run lint typecheck build test --force`, asserting the
  `Cached:  0 cached` line rather than the task count.
- `pnpm swift:gate`, grepping `Executed [0-9]+ tests` and recording each number —
  swift-testing's `Test run with 0 tests in 0 suites passed` is a green zero.
- `git diff <base>...HEAD -- packages/mcp` is 0 lines (A12).
- Render the mock's `#attention` frame in both schemes and confirm the accent
  budget: zero filled red on the list, one on `Start research` (A10).
- Fill spec §6 and §8.

## Order and why

2 before 3 and 4 because both producers need the vocabulary the kind and the
exhaustive switch establish. 3 and 4 are independent of each other and touch
disjoint files. 5 last because the property is only true once both producers
exist — running it earlier would assert a state the code has not reached.

## Risks

| Risk | Handling |
|---|---|
| Stale Swift objects after `HostNotices.rows` gains a parameter | `rm -rf apps/macos/.build` before diagnosing any failure in an untouched file. Named in slice 4. |
| The budget producer widening what the dot means | A2 pins the warning tone to **no row**. The dot fires on breach and only breach, unchanged. |
| A sibling macOS runner conflicting | File discipline is stated in spec §4. This branch does not touch `dossier-pairing-mock.html`, `ComposerModel.swift`, `RefusalCard*.swift` or `ShellStore.swift`. |
| The invariant test passing vacuously | The matrix includes the all-empty case (both sides false) and every single-producer case (both sides true), so a test that always compared `false == false` would fail. |
