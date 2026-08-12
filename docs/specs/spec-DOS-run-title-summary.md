# spec-DOS-run-title-summary — the generated pair, carried rather than invented

**Status:** In review
**Brief:** `docs/features-to-triage/DOS-run-title-summary.md`
**Master brief:** `docs/features-to-triage/APPS-00-product-brief.md` lines 68, 146
**Surfaces:** macos · contract · dossier-kit — (api read-only, see §4)
**Branch:** `feature/DOS-run-title-summary` off `ai/monorepo-and-design-contract`
**Builds on:** `DOS-ledger` (label-at-commit), `DOS-run-host` §3.9 (the
provisional title), `DOS-keys-budgets` (the spend model)
**Deferred by:** `DOS-run-host` §9.3 item 3. **An original product requirement,
not a follow-up.**

---

## 1. What this is

The owner's sentence: *"The apps should all be able to show their balances and
usage, with transactions shown against each deep research **AI generated title
and one-line summary**."* Every other half shipped. What labels a transaction
today is the person's own words.

This feature does **not** generate a title. It **carries** one that is already
generated, decides what a run with no generated pair gets, and closes the
promise that `provisional` makes.

That distinction is the whole spec. A generated title that quietly bills a
provider key is the surprise the entire budget apparatus exists to prevent, and
the cheapest way to ship that surprise is to add a "small" model call on the
client because the pair was not to hand.

## 2. What is already closed — grep before you build

The brief warned the round had already-closed claims. **Eight of this brief's
own requirements are already built**, and the feature is much smaller than the
brief implies. Recorded so the next reader does not rebuild them:

| Claim in the brief | State | Where |
|---|---|---|
| A label type with three provenances and no fourth | **built** | `packages/contract/src/label.ts:19` |
| `labelFromQuestion` total — never a blank title | **built** | `label.ts:108` |
| Never downgrade a generated label | **built** | `upgradeLabel`, `label.ts:134` |
| A charge cannot be unlabelled | **built** | `commitRequestSchema.label` required, `budget.ts:886` |
| The wire type for replacing a label | **built** | `setLedgerLabelRequestSchema`, `ledger.ts:578` |
| An HTTP route to upgrade a label | **built** | `PUT /v1/ledger/:runId/label`, `ledger.controller.ts` |
| Never-downgrade enforced in the store's own filter | **built** | `ledger.memory.store.ts:113`, `ledger.mongo.store.ts:151` |
| A Swift twin of the whole label model | **built** | `packages/dossier-kit/Sources/DossierKit/Ledger.swift` |
| The two label states drawn in the **web** mock | **built** | `dossier-web-mock.html:597,629` |

**The transport is complete. What is missing is a producer, a resolution, and
the macOS half of the picture.** Nothing in the repo has ever set a label to
`generated`, so `provisional` is currently terminal in practice — the row shows
"Summary pending" for ever, which is a promise the product cannot keep.

## 3. Where the generation tokens come from

**They come from the engine, they are already metered, and the apps add zero
new model calls.** This is the decision the brief flagged as most likely to
ship wrong, so it is stated with its evidence rather than asserted.

`packages/mcp/src/server.ts:4986-5011` already runs, on every completed run:

```ts
const before = await store.getRun(run.id);
if (before?.title && before.summary) return;        // de-duplicated
await runner.reserveUtilitySpend(`title:${run.id}`); // metered BEFORE the call
const summary = await utility.summarise(markdown);
if (!summary.ok) {
  await store.appendJournal(run.id, 'note', `Title/summary generation failed: …`);
  return;                                            // failure recorded, not swallowed
}
await store.saveRun({ ...current, title: …, summary: … });
```

Four properties make this the honest source, and all four are pre-existing:

- **It is not silent.** `reserveUtilitySpend` reserves `UTILITY_CALL_BAND`
  (`$0.002–$0.08`, mid `$0.02`, *"one utility-model call over a report-sized
  context"*) at its **high** end, under the label `title:<runId>` and the kind
  `util`, in the engine's own spend ledger. The engine's own comment records
  why: *"automatic titling fires on every completed run … Cheap is not free,
  and a loop of cheap is not cheap."* That lesson is already learned; this
  feature must not un-learn it by adding a second, unmetered call elsewhere.
- **It is opt-out by construction.** `if (!utility) return;` — a deployment
  with no utility model configured generates nothing and is charged nothing.
- **It cannot double-bill.** The `before?.title` check runs *before* the
  reservation, because several MCP clients share one store and each polls the
  same runs.
- **It already refuses to guess.** Its system prompt: *"Never invent findings
  the report does not contain; if the report is thin, say what it actually
  establishes."*

**Cost of this feature: $0.00 marginal.** No new provider call is added on any
surface. The engine is off-limits to edit and needs no edit — it is already the
producer the brief hoped for ("output the engine already produces").

### 3.1 So what does the app do?

It carries the pair, through a seam that has exactly one entry point.

`DOS-run-host` §3.9 predicted the shape and this spec builds it unchanged: *"a
later `titleGenerated` event overwrites it through the same replay path that
sets it now."* A new `RunEvent.Kind.titleGenerated` carrying a title and a
summary, replayed onto `RunRecord`, is the whole mechanism. The macOS spend
view is a projection over run journals (`SpendLedger`), so a journal event is
the *only* place a label can change without introducing the second source of
truth `RunRecord` explicitly forbids.

The **caller** of that seam — whoever reads a finished runner's output and has
the pair to hand — remains deferred (§9). This spec builds the seam, the
replay, the resolution and the tests, not a fabricated parser. The Mac holds no
report content today (`RunEngine.memberDone` carries a detail line and nothing
else), so a producer written now would have nothing to read.

## 4. What a failed, stalled or refused run gets

**A label, always, and never an invented one.** Three provenances stay; no
fourth is added. What varies is which sentence the summary carries, and that is
free text on the wire already (`max(600)`), so this is not a wire change.

| Situation | Provenance | Title | Summary |
|---|---|---|---|
| The pair arrived | `generated` | the model's | the model's |
| Charge committed, run still live | `provisional` | the person's words | "Summary pending — this run's label is provisional." |
| Generation ran and failed | `unavailable` | the person's words | "The title for this run could not be generated." |
| **Run settled with no report at all** — failed, stalled, cancelled, refused | `unavailable` | the person's words | **"This run produced no report to summarise."** |
| **Run settled, no utility model configured** | `unavailable` | the person's words | **"No summary model is configured for this run."** |

The last two rows are this feature's decision. Reusing *"The title for this run
could not be generated"* for a cancelled run would imply a report existed and
an attempt was made — a small lie by implication, and the product's one claim
is that it does not guess. **No summary is invented for a run with no output;
the row says there was no output.**

**Checked against `claude-fable-5`** (in-family; `codex: opted out
(ORCHESTRATOR.md) -> claude`). It reached the same recommendation and named the
strongest counter: three untyped constants become a covert fourth provenance
that clients string-match, breaking on the first copy edit. That counter is
taken seriously and mitigated rather than dismissed — the sentences are
**named, exported constants** in the contract with Swift twins and a shared
fixture, provenance stays the only machine-facing discriminant, and §8 asserts
that no client branches on the text.

### 4.1 `provisional` is a promise, and it must be closed

This is the sharpest consequence and it is not in the brief. "Summary pending"
tells a user something is coming. If generation never lands, the row keeps
promising for ever — an unlabelled debit wearing a politer hat.

So `resolveSettledLabel` runs when a run reaches a terminal state: a
`provisional` label on a settled run becomes `unavailable` with the reason that
actually applies. `generated` is untouched (`upgradeLabel`'s rule already), and
a still-live run is untouched — *pending* is true while it is pending.

### 4.2 The swap is legible as the same row

The brief requires the upgrade not be silent. The row is keyed by `runId` and
the **title is the stable part**: a provisional title is the first clause of
the question, and the generated title is about the same run, so the row does
not jump. What changes is the summary line and the provenance. The mock draws
both states in the same row shape, in the same order, with the same amount —
`design/mocks/html/dossier-macos-mock.html`, committed on this branch.

## 5. Files this feature owns

Named explicitly because `DOS-fleet-link-surface` is live in `apps/web` and
`apps/admin` this wave. **This feature touches neither**, and touches no Nest
module (so `apps/api/src/app.module.ts` is not a conflict surface here).

| File | Change |
|---|---|
| `packages/contract/src/label.ts` | the reason constants, `generatedLabel`, `resolveSettledLabel` |
| `packages/contract/src/label.test.ts` | **new** — the resolution table and totality |
| `packages/dossier-kit/Sources/DossierKit/Ledger.swift` | the Swift twins of the above |
| `packages/dossier-kit/Tests/DossierKitTests/LedgerLabelResolutionTests.swift` | **new** |
| `apps/macos/Sources/DossierRunLifecycle/RunJournal.swift` | `titleGenerated` kind + its payload |
| `apps/macos/Sources/DossierRunLifecycle/RunRecord.swift` | replay of the event + settle-time resolution |
| `apps/macos/Sources/DossierRunLifecycle/RunEngine.swift` | the producer seam |
| `apps/macos/Tests/DossierRunLifecycleTests/RunTitleSummaryTests.swift` | **new** |
| `design/mocks/html/dossier-macos-mock.html` | the three label rows (committed) |

`packages/mcp` is **not edited**. No engine change is needed, and none is
raised — §3 is the reason.

## 6. Not here, and why

- **The caller that parses a runner's output.** §3.1. The Mac holds no report
  content; a parser now would read nothing. Deferred child.
- **The API upgrading a cloud row.** `PUT /v1/ledger/:runId/label` already
  exists and already refuses a downgrade. Its caller is the same deferred
  parser. This spec adds no route and no controller change.
- **`titleProvenance` on `runSchema`.** A client reading a `Run` cannot yet
  tell a quoted title from a generated one. Real, and a wire change to a merged
  schema that `DOS-fleet-link-surface` is live against — deferred rather than
  raced. Recorded as a child.
- **Web and admin ledger rows.** Sibling's surfaces this wave.
- **iOS.** No iOS surface reads a label yet.

## 7. The Nest DI note

This feature adds no provider, no module and no injection. The DI hazard the
fleet records does not apply, and no container-boot test is added for a change
that does not touch the container — a test asserting an unchanged graph is
noise. Stated so its absence reads as a decision rather than an oversight.

## 8. Acceptance

- **A1.** No surface in `apps/` or `packages/` other than `packages/mcp` calls a
  model to produce a title or summary. Asserted by grep in review; the diff adds
  no AI SDK import.
- **A2.** `resolveSettledLabel` is total: every `(provenance × terminal reason)`
  pair yields a valid `RunLabel` with a non-blank title and summary.
- **A3.** A settled run with no generated pair never keeps a `provisional`
  label, and never carries a summary invented from its question.
- **A4.** A `generated` label survives a later `provisional` or `unavailable`
  arrival, in both languages, including out of order.
- **A5.** A live run keeps `provisional` — resolution fires on settle only.
- **A6.** The TS and Swift constants are identical, pinned by a shared fixture,
  so a copy edit that changes one and not the other fails a test.
- **A7.** No client branches on the summary *text*; provenance is the only
  discriminant. Asserted by grep for the constants outside their definition and
  their tests.
- **A8.** A journal written before `titleGenerated` existed still replays —
  unknown kinds already decode to `.memberProgress`, and the new payload is
  Optional.

## 9. Deferred children

| # | Item | Why not here |
|---|---|---|
| 1 | **The output parser that calls the seam** | The Mac holds no report content. The seam, its replay and its tests are built; the caller needs a runner protocol that returns a report path. |
| 2 | **`titleProvenance` on `runSchema`** | A wire change to a merged schema a sibling is live against this wave. §6. |
| 3 | **The API-side caller of `PUT /ledger/:runId/label`** | Same parser as #1, on the cloud side. |
| 4 | **Web/admin ledger label states** | Sibling owns those files this wave; the web mock already draws them. |

---

## 10. Progress

**Status: ready to merge.** Stopped before merge, as instructed.

### What backs each criterion

| # | Criterion | Evidence |
|---|---|---|
| A1 | No app surface calls a model | `git diff` over the branch adds no `generateText`, no `@ai-sdk`, no provider import. 11 files touched, all named in §5. |
| A2 | `resolveSettledLabel` is total | Driven over every `provenance × reason` pair in both languages. |
| A3 | A settled run never keeps `provisional`, never invents | `testEveryTerminalPathLeavesAWellFormedLabel` drives four terminal paths; `testNoSummaryIsInventedForARunWithNoOutput` asserts the question's own words are absent from the summary. |
| A4 | `generated` survives a later arrival | TS + Swift, including out of order and after a settle. |
| A5 | A live run keeps `provisional` | `testALiveRunKeepsSayingPending`. |
| A6 | TS and Swift constants identical | `label.fixtures.json`, read by both suites. |
| A7 | Nothing branches on the summary text | Grep: the sentences occur only in their definitions and one comment. |
| A8 | Older journals still replay | Round trip from raw JSON with no `generated` key, plus an unknown-kind case. |

### Gate evidence

- `turbo run lint typecheck build --force` — **19 successful, 19 total · `Cached: 0 cached, 19 total`**, RC 0.
- Tests, run **per package serially** (see below): contract **686** (663 baseline + 23 here), api **1201**, app-mcp **244 passed | 1 skipped**, web **422 passed | 7 skipped**, admin **51**. Every one at baseline.
- `pnpm swift:gate` cold, RC 0 — kit **305** (290 + 15), typefaces **21**, macOS **1054** (1040 + 14), iOS **75** ×2.

**The combined `turbo … test` run is red on this machine and it is contention, measured rather than assumed.** Two runs produced 194 and 346 `Exceeded timeout of 5000 ms for a hook` with **zero** assertion failures, and the set of failing suites *changed between runs* (2 then 5) — which a defect does not do. Every failure was a `*.mongo.spec.ts`, Mongo was reachable (`nc -z 127.0.0.1 27017`), and load average was **166 / 293 / 368** from work outside this fleet. Run alone, `api` is 63/63 suites and 1201/1201 tests with 0 timeouts. No timeout was raised.

### Three things building it found

1. **The engine is already the producer, and already meters it.** §3. Eight of the brief's requirements were already built. The feature is a seam and a resolution, not a generator.
2. **A generated summary can be nine times the wire limit.** The engine's store permits 5,000 characters, `runLabelSchema` permits 600. Unhandled, a successful generation is a 400 at commit — a run that worked, recorded as one that failed.
3. **The label cut was wrong for astral text.** Cutting at code points (needed so Swift and TS agree) overruns the UTF-16 length the schema measures, by up to a factor of two. Found by a property test over emoji, not by review.

### Out of scope, and reported rather than fixed

**`RunEvent.refusal` never survives the journal.** `RunEvent`'s hand-written
`init(from:)` in `apps/macos/Sources/DossierRunLifecycle/RunJournal.swift`
decodes `meta`, `cents`, `failure` and the rest, but has no line for `refusal`.
Swift gives an Optional stored property an implicit `nil`, so this compiles and
the field is silently always nil. Proved, not inferred: a `RunEvent` carrying a
`RunRefusal` encodes with `headline` present in the JSON and decodes with
`refusal == nil`.

The consequence is that a budget refusal written to a run journal is lost on
replay, so the refusal a person could act on disappears when the app restarts.
It belongs to whoever owns `RunHost.TickReport.refusals` (run-host deferred
child 7) and is one line to fix; left alone here because the repo's rule is to
mention unrelated problems rather than fix them, and a drive-by edit to that
decoder is a conflict for a feature already in flight.

This feature's own `generated` field is decoded explicitly for exactly that
reason, and `testAGeneratedPairSurvivesTheJournalRoundTrip` goes through JSON
rather than building the event in memory — which is what makes the class of bug
visible at all.
