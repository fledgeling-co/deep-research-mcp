# spec-DOS-run-attention — one Attention row, the two producers it still lacks, and the invariant that keeps the dot honest

**Status:** Ready for Work · **Surface:** macos · **Priority:** P1
**Brief:** `docs/features-to-triage/DOS-run-attention.md`
**Deferred by:** `DOS-run-host` (§9.7), `DOS-spend-commit` (§8),
`DOS-macos-progress` (§12.5), `DOS-mac-unrendered-states`
**Plan:** `docs/plans/plan-DOS-run-attention.md`

---

## 1. The brief is half-built, and the half that is missing is not the half it names

The brief says *"four producers, no renderer."* Checked against the tree, the
renderer exists and three of the four producers reach it. `DOS-mac-unrendered-states`
merged at `374db3e` and built the row the four specs independently asked for:

| Piece | Where | State |
|---|---|---|
| The one `Attention` row | `StatusSnapshot.Attention` + `.Kind` | **Built** |
| Lenient `Kind` decoding | `StatusSnapshot.swift:623` — unknown raw → `.unrecognised` | **Built** |
| Producer 1 — `TickReport.refusals` | `HostNotices.rows` → `kind: .refusal` | **Built** |
| Producer 2 — `progressReportsSuppressed` | `HostNotices.rows` → `kind: .suppressed` | **Built** |
| Producer 3 — the spend refusal card | `RefusalCard.swift`, `RefusalCardModel.swift`, `ComposerModel.spendRefusal` | **Built** |
| The renderer | `PopoverModel.AttentionRow` + `PopoverView.attention:83` | **Built** |
| The seam | `StatusProjection.compose(notices:)` — run rows `+` host rows | **Built** |

This is the fourth time this fleet has paid for the same lesson, and
`ORCHESTRATOR.md` states it: *check a deferred claim against the tree before
briefing it.* The brief was written from four specs' deferral notes, and round 6
closed most of what they deferred.

So this item is **not** a rebuild. It is the three things that are genuinely
still missing, each verified by grep before it was written down.

### 1.1 Gap A — the dot lights and the list is empty

`StatusSnapshot.needsAttention` (`StatusSnapshot.swift:658`) is true when **any**
of three things holds:

```swift
!attention.isEmpty
    || budgets.contains { $0.presentation.tone == .breached }
    || runs.contains { $0.state == .failed || $0.state == .stalled }
```

Two of the three have a producer. A failed or stalled run becomes a `.failure`
row in `RunProjection.attention`. A breached budget becomes **nothing**:
`grep "kind: .budget"` over `apps/macos/Sources` returns zero hits.

And `PopoverView.attention` hides the whole section when the list is empty:

```swift
if !model.attention.isEmpty {
```

So a Mac with a breached budget and no failed run grows the menu bar dot and
opens a popover that says nothing about why. That is the precise failure the
mock's own note names: *"The dot says something is here; this list is the only
place that says what."*

The `.budget` kind is not missing. It is **dead code that already renders** —
`AttentionRow.title(for:)` returns `"A budget needs attention"` and
`chipTitle(for:)` returns `"Budget"` (`PopoverModel.swift:90,105`), and no value
has ever reached either. The work is a producer, not a renderer.

### 1.2 Gap B — the brief's producer 4 is already in the tree, and nobody reads it

The brief defers producer 4 to *"a failed networking call, once `DOS-mac-networking`
lands."* It does not need to wait. `RunHost.TickReport` already carries it:

```swift
/// Reports that went out and came back badly. Carried the same way
/// `publishError` is: the tick still did its work.
public var progressReportErrors: [String] = []
```

Declared at `RunHost.swift:58`, assigned at `:219` from
`RunProgressReporter`'s summary, and read by **nothing outside the test suite** —
`grep progressReportErrors` returns the declaration, the assignment and five
assertions in `RunHostProgressTests`. It is computed on every tick and discarded
by the only caller, which is exactly the condition `refusals` and
`progressReportsSuppressed` were in before `HostNotices` existed.

A report that went out and came back badly **is** a failed networking call. It is
the brief's fourth producer, already computed, and it reaches the same row rather
than inventing a fifth channel — which is the thing the brief asks for by name.

`DOS-mac-networking` has not landed and this item builds nothing toward it and
touches none of its surface.

### 1.3 Gap C — nothing stops the next producer re-opening Gap A

Gap A is not a typo, it is a **class**. `needsAttention` and the attention list
are two independent computations over the same snapshot, and nothing holds them
together. A sibling adding a fourth clause to `needsAttention` re-opens the hole
with no test failing.

## 2. What this item is not

- **Not a second renderer.** One row, more producers. There is no path added that
  "also shows" a notice, and the brief is explicit that a second path is how this
  ends with four renderers instead of none.
- **Not a widening of what the dot means.** The budget producer fires on
  `.breached` and on nothing else, exactly matching the clause it is closing.
  Firing at the 80% warning threshold would make the menu bar dot appear where
  nothing currently makes it appear — a product decision, not a wiring job (§9).
- **Not a second opinion about a budget.** `BudgetPresentation.resolve` stays the
  only thing that decides what a budget's tone is. The producer **reads** that
  verdict; it does not form one.
- **Not a dismissal model.** No `dismissNotice` intent is invented, for the reason
  `DOS-mac-unrendered-states` D6 already gave.
- **Not a networking feature.** `DOS-mac-networking` owns the Mac's networking
  path. This reads an error string the reporter already produces.

## 3. Decisions

### D1 — The delivery failure gets its own `Kind`, and the existing cases are untouched

A report that came back badly is neither of the two kinds already in the enum,
and collapsing it into either would state something false:

- **Not `.failure`.** That kind means *"A run stopped"*. The run did not stop —
  it is running fine and its progress simply did not arrive somewhere else.
- **Not `.suppressed`.** That kind means nothing went wrong, in
  `RunProgressReporter`'s own words: *"Distinct from an error: nothing went
  wrong."* An error is the opposite claim, and the row's tone turns on it.

So `Kind` gains `delivery`. The three original cases and the two round-6 cases
are untouched.

### D2 — Adding a `Kind` is a decoding question first, and round 6 is what makes it safe

This is the warning the brief carries, and it is worth restating because the
answer is not "be careful":

`Attention` sits inside `decodeIfPresent([Attention].self)` in
`StatusSnapshot.init(from:)`. A synthesised enum decoder throws on an unknown raw
value, a throw inside that array propagates, and `StatusReader` degrades **any**
throw to `.empty` — so one unknown attention row would blank the budgets, the
fleet and the runs together. That is `DOS-ios-shell`'s shipped bug.

`DOS-mac-unrendered-states` fixed it at `StatusSnapshot.swift:623`:

```swift
public init(from decoder: Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = Kind(rawValue: raw) ?? .unrecognised
}
```

That fix is what makes adding `delivery` safe, and the safety is **asserted
rather than assumed**: a status file carrying `"kind": "delivery"` decodes to
`.unrecognised` on a build that predates it, with the rest of the snapshot
intact. The test is written from the older build's point of view, which is the
only point of view from which the bug was ever visible.

### D3 — `isWarning` becomes exhaustive, so a sixth kind cannot pick its own tone

`AttentionRow.isWarning` is currently `kind != .suppressed`
(`PopoverModel.swift:118`). That is not a switch, so `delivery` — and every kind
after it — would silently become a warning without anyone choosing.

It becomes an exhaustive `switch`. `title(for:)` and `chipTitle(for:)` already
are, and they fail to compile until the new case is handled, which is the
behaviour wanted: adding a kind should force three decisions, not one.

`delivery` is a warning. Something a person expected to happen did not.

### D4 — The budget producer is pure, lives beside the verdict it reads, and fires only on breach

`BudgetAttention.rows(for:)` takes `[StatusSnapshot.Budget]` and returns the rows
for those whose `presentation.tone == .breached`. It lives in `AppCore` beside
`BudgetPresentation`, because that is what it reads and it needs nothing from the
lifecycle target — so it is testable without a host, a clock or a file.

`StatusProjection.compose` calls it. That file's own comment says budgets are
passed straight through so that *"this feature must not become a second opinion
about a budget"*. Reading `presentation.tone` is not a second opinion — it is
consuming the single one, and the producer contains no threshold, no comparison
and no arithmetic of its own.

The sentence names the provider, what it has spent, its ceiling and its period —
`"OpenAI has spent $26.10 of its $25.00 ceiling for Aug."` These are **settled
ledger amounts**, not a cost estimate: the estimate-band rule governs what a run
*will* cost, and there is no path here that turns a band into a number.

### D5 — Order: work in flight, then what stops the next one, then the machine

`compose` becomes `runRows + budgetRows + notices`, and `HostNotices` emits
`refusals + deliveryErrors + suppressions`.

Run rows first is unchanged and its reasoning stands — the work is what a person
came to look at. Budget rows go next because a breached ceiling is the thing that
stops the *next* run, which is more actionable than a standing condition about
the machine. Within the host's rows, events (a refusal, a rejected report) come
before standing conditions (a suppression), which is the same two-lifetime
grouping the mock's note draws.

### D6 — The invariant is asserted over the producer, and the safety net stays

After D4 the property holds: for any snapshot `compose` builds,
`needsAttention == !attention.isEmpty`. Every clause of `needsAttention` now has
a producer, and every producer sets a row.

**`needsAttention`'s extra clauses are kept anyway.** Reducing it to
`!attention.isEmpty` would be correct for composed snapshots and a regression for
decoded ones: a status file written by an older build carries a breached budget
and no budget row, and the dot would stop lighting for it. The clauses are the
belt-and-braces path for exactly that file, and the comment says so.

So the invariant is asserted where the bug lived — over `compose`, across a
matrix of inputs, rather than as a comment on the property. A future clause added
to `needsAttention` with no producer fails that test.

## 4. Scope

**Files this item owns:**

- `apps/macos/Sources/AppCore/State/StatusSnapshot.swift` — the `delivery` kind,
  the `needsAttention` comment.
- `apps/macos/Sources/AppCore/Presentation/PopoverModel.swift` — `title`, `chip`,
  exhaustive `isWarning`.
- `apps/macos/Sources/AppCore/Presentation/BudgetAttention.swift` — **new**, the
  budget producer.
- `apps/macos/Sources/DossierRunLifecycle/Host/HostNotices.swift` — the delivery
  producer.
- `apps/macos/Sources/DossierRunLifecycle/Host/RunHost.swift` — pass
  `progressReportErrors` into `notices.rows`.
- `apps/macos/Sources/DossierRunLifecycle/StatusProjection.swift` — call the
  budget producer in `compose`.
- `design/mocks/html/dossier-macos-mock.html` — the `#attention` frame.
- The Swift test targets: `AppCoreTests`, `DossierRunLifecycleTests`.

**Out, and deliberately:** `packages/mcp` (0 diff lines), `design/DESIGN.md`,
`ORCHESTRATOR.md`, `docs/features-to-triage/LEDGER.md`,
`orchestrator-hierarchy.html`, `design/mocks/html/dossier-pairing-mock.html`
(a sibling runner owns it this wave), `apps/ios`, `apps/api`, `apps/web`,
`packages/contract`, and the round-6 refusal surfaces — `RefusalCard.swift`,
`RefusalCardModel.swift`, `ComposerModel.swift` — which are left entirely alone
so a sibling cannot conflict with this branch.

## 5. Acceptance criteria

| # | Criterion |
|---|---|
| A1 | A breached budget produces exactly one `.budget` attention row naming its provider, spend, ceiling and period. |
| A2 | A budget at or under its ceiling — including one at the 80% warning tone — produces **no** row, so the dot's meaning is unchanged. |
| A3 | A budget with no ceiling set produces no row: an absent budget is not a breached one. |
| A4 | `TickReport.progressReportErrors` reaches `StatusSnapshot.attention` as a `.delivery` row. |
| A5 | A delivery error is latched like a refusal and capped with it, and a suppression still does not outlive its cause. |
| A6 | For every snapshot `compose` builds, `needsAttention == !attention.isEmpty`, over a matrix covering each producer and their combinations. |
| A7 | A status file carrying `"kind": "delivery"` decodes to `.unrecognised` on a build without the case, and the budgets, fleet and runs survive. |
| A8 | A status file carrying a breached budget and no attention row still reports `needsAttention` — the older-build path is not regressed. |
| A9 | `isWarning` is exhaustive: every kind's tone is a stated choice, and `.suppressed` remains the only non-warning. |
| A10 | The attention list spends **zero** filled-red moments; the popover's one filled red is still `Start research`. |
| A11 | No new producer reaches a terminal block, and no row uses an `info` tone. |
| A12 | `packages/mcp` has 0 diff lines. |

## 6. Verification record

Filled from the gates at the end of the run — see §8.

## 7. Design rules this feature draws, and how each is held

| Rule | How |
|---|---|
| One proof-red **filled** moment per viewport | The attention list renders chips and text only. DESIGN.md exempts red text, rules and washes from the budget — only fills count — and this list has none. `Start research` keeps the panel's one filled moment. Asserted as a value. |
| A breached budget is never a filled red bar | The budget row is a chip and a sentence. `MeterStyle` still has no red case and none is added; the producer emits no meter at all. |
| Costs are estimate bands, never quotes | The budget sentence quotes **settled** spend against a ceiling, which is a ledger fact. No path here consumes `costLow`/`costHigh` or produces a single number for an estimate. |
| No fake progress percentages | Nothing added exposes a fraction. |
| The dark terminal block only where a run executes | Neither producer touches `RunLine` or `lines`. A breached budget and a rejected report are not runs, and `RunTerminalBlock` takes a `StatusSnapshot.Run`, which neither producer can construct. |
| `--info` marks provenance, never run status | `AttentionRow` has no info tone and none is added; `delivery` is a warning. |
| Reading register serif, chrome grotesk, numbers mono | The row's title and detail use the existing `AttentionRow` treatment unchanged; the mock's new rows reuse `.sm` / `.xs muted` / `.chip`. |

## 8. Progress

Filled as slices land.

## 9. Deferred children

| Child | Why |
|---|---|
| **Warning the dot at the approach, not only the breach** | DESIGN.md §7 says *warn on approach*, and the Keys screen already draws an `87% used` chip. Making the **menu bar dot** light at 80% is a different claim from drawing a warning on a screen a person chose to open, and it changes what the dot means for every installation. A product decision, and out of scope for closing a hole. |
| **A delivery error a person can act on** | The row states the host's sentence. *"The fleet rejected this Mac's credential"* has an obvious action — re-pair — and no control here offers it. Routing it needs the pairing surface, which a sibling owns this wave. |
| **Dismissing a notice** | Inherited unchanged from `DOS-mac-unrendered-states` D6. Still building ahead of evidence. |
| **The window's own attention surface** | The rows render in the popover, which is where the mock draws them. Whether the main window should repeat them is a design question the mocks do not currently answer. |

## 10. What cannot be verified here

- That a person **sees** the dot and the row together in a running app.
  `apps/macos` has no XCUITest harness, so the popover is exercised by
  construction in `DossierUITests` and the relationship between the dot and the
  list is asserted over the model rather than over pixels.
- That a delivery error is ever produced by a real network. `RunProgressReporter`
  produces the string; no fleet exists in this repo to reject a credential for
  real, so the producer is driven by a stub transport as the round-5 progress
  tests already drive it.
