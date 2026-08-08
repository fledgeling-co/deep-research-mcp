# spec-DOS-widgets — Live Activities and widgets

**Status:** In review · **Brief:** `docs/features-to-triage/DOS-widgets.md`
**Surface:** iOS · macOS · native · **Priority:** P1
**Branch:** `feature/DOS-widgets` · **Base:** `ai/monorepo-and-design-contract`

---

## 1. What this is

The run state, outside the app. A run lasts 4–60 minutes and the entire point of
dispatching one is that you stop watching it, which makes the app the wrong place
for its status — the user is by definition somewhere else.

Concretely: one **timeline engine** shared by every surface, plus the hosts that
render it — the iPhone's Live Activity (Lock Screen, three Dynamic Island
presentations, StandBy), its Home Screen and Lock Screen accessory widgets, a
Control Centre control, and the Mac's Notification Centre / Desktop widget. The
Mac's menu bar icon is the Mac's Live Activity and **already exists**
(`DossierUI/MenuBar/MenuBarIcon.swift`, merged with `DOS-macos-shell`); this
feature drives it from the same engine rather than rebuilding it.

Everything here is drawn in `design/mocks/html/dossier-widgets-mock.html` and the
Live Activity card in `design/mocks/html/dossier-ios-mock.html`. Nothing is
invented.

## 2. The failure this is designed against

> A Live Activity still showing "running" an hour after the run died.

The mock states the rule: the Activity *"starts when a run starts and ends when
it settles — including when it fails, stalls, or is refused for budget."*

That failure has a specific mechanism, and the mechanism dictates the design. A
Live Activity is updated by **someone sending it an update**. If the writer dies
— the Mac sleeps, the CLI is killed, the network drops, the process is OOM'd —
nothing sends the terminal update, and the Activity is left frozen on its last
frame forever. **An Activity whose only exit is an update it may never receive is
already broken.**

So the engine ends an Activity on *two independent grounds*, and the second does
not depend on anyone being alive to say so:

1. **The run settled.** Its state is `done`, `failed` or `cancelled`, or the
   caller reports a budget refusal.
2. **A watchdog fired.** The run is still nominally live but either the status
   snapshot has not been rewritten for `stallDeadline`, or the run has been live
   past `absoluteCeiling`. Both are computed from `now` and the snapshot's own
   `updatedAt`, so they fire on the *reader's* clock with no cooperation from the
   writer at all.

`ActivityLifecycle.directive(for:now:)` is a pure function of a snapshot and a
clock. There is no code path that produces `.update` for a run that has breached
either deadline, and that is the property the tests assert.

### The two deadlines, and where the numbers come from

| Constant | Value | Why this number |
|---|---|---|
| `staleWindow` | 30s | `StatusSnapshot.freshnessWindow`, matched deliberately. Six missed writes at lifeline's 5-second cadence. Crossing it makes the widget **state** its data is old; it does not end anything. |
| `stallDeadline` | 5 min | Sixty missed writes. A writer that has gone quiet for five minutes while claiming a live run is not slow, it is gone. This is the deadline that catches the sleeping Mac. |
| `absoluteCeiling` | 90 min | The product's own stated ceiling is a 60-minute run; 90 gives 50% headroom. A run that has been "live" for longer than any run can be is finished, whatever the snapshot says. |

`absoluteCeiling` is the backstop for the case `stallDeadline` cannot see: a
writer that is alive and keeps rewriting the snapshot while the *run* underneath
it is wedged. Fresh data about a dead run reads as healthy to every
freshness check, so the second deadline is measured against the run's own elapsed
time instead.

## 3. Scope boundary

**In:** the shared timeline engine and every presentation reduction; the Live
Activity lifecycle and its watchdog; timeline planning and the staleness
statement; deep links; the iOS widget extension, Live Activity and Control Centre
control; the macOS widget extension; wiring the existing menu-bar states to the
engine; the `ios:gate` that compiles all of it.

**Out, and owned elsewhere:**

- **Writing the status snapshot.** `DOS-run-lifecycle` owns it and is in flight
  in a sibling worktree. This feature only ever *reads* it — the same posture the
  shell takes, and for the same reason.
- **Push-driven ActivityKit updates.** The brief's own open question. Remote
  updates need an APNs `push-to-start` token path and a server fan-out, which is
  `DOS-run-lifecycle` + `apps/api` work. What this feature builds is the
  lifecycle *decision*; whether the decision arrives locally or by push is the
  transport, and the engine is indifferent to it. Deferred child, §10.
- **Actually starting a run from the Control Centre control.** The control writes
  an intent and opens the app; `DOS-run-lifecycle` owns what happens next.
- **The terminal block.** It does not travel (mock: "it is the app's one dark
  object and it depicts a CLI executing; a widget has neither the room nor the
  reason"). No widget surface renders one.

## 4. Where the shared code lives, and why not somewhere else

`packages/dossier-kit` — the platform-neutral Swift library, already
`.macOS(.v14), .iOS(.v17)`, already the Swift mirror of `packages/contract`.

The acceptance sketch requires *"Mac and iPhone widgets are driven by shared
timeline code, not two implementations that drift."* Only one existing target can
be linked by both an iOS widget extension and a macOS widget extension, and that
is dossier-kit. `apps/macos/Sources/AppCore` is `.macOS(.v14)`-only and belongs
to another brief.

### The second reader, stated rather than hidden

`AppCore.StatusSnapshot` decodes the status contract for the Mac shell.
`DossierKit.WidgetSnapshot` decodes **the same JSON** for the widget surfaces.
That is two decoders of one contract, which is exactly the drift hazard this repo
has been bitten by twice (two device tables, with a real duplicate-key
reproduction).

It is accepted here for one reason and mitigated by the repo's own established
mechanism:

- **Accepted** because the alternative is moving `StatusSnapshot` out of AppCore,
  which is merged code a live sibling worktree (`DOS-run-lifecycle`) is writing
  against right now. Refactoring the type under a concurrent writer buys one type
  and guarantees a rebase conflict on the file that matters most.
- **Mitigated** by `packages/contract/src/status.fixtures.json` — a fixture table
  that **both** `AppCoreTests` and `DossierKitTests` decode and assert field by
  field. This is the same mechanism that pins `Budget.swift` to `budget.ts`
  (`budget.fixtures.json`), and it has the same property: drift on either side
  fails the *other* side's suite.

`WidgetSnapshot` is deliberately a **narrower** read than `StatusSnapshot` — it
takes the live run, the budgets, the fleet counts, attention and freshness, and
ignores the rest. A widget that decoded fields it never renders would fail the
fixture for changes that cannot affect it.

## 5. The design rules, made structural

The fleet's discipline is that a design rule which can be expressed as a type
becomes one — `BudgetMeterStyle` has no red case, so a breached budget *cannot*
be drawn as a filled red bar. Three rules get the same treatment here.

**No fake progress percentage.** `RunProgressView` carries `elapsed: Duration`,
`running/done/retrying: Int` and nothing else. There is no `fraction`, no
`percent`, no `Double` in the type. A percentage cannot be rendered because there
is no field to render it from.

**The accessory families have no colour.** Lock Screen accessory widgets render
in the system's vibrant monochrome, so the mock's rule is *"the breached-budget
and running states must differ by glyph and number rather than by hue."*
`AccessoryEntry` is a separate type from `PaperEntry` and carries `glyph: Glyph`,
`headline: String`, `detail: String` — **no colour field of any kind**. A colour
cannot leak into an accessory rendering because the value that reaches the view
has nowhere to put one.

**Costs are bands.** The entry types carry `CostBand` (already in dossier-kit,
already `~$3–7` with an en dash) and never a `Decimal` amount for a run's cost.

## 6. Presentations, and what each drops

Every presentation is a reduction of one `WidgetSnapshot`. What matters is what
each **drops**, because a reduction that truncates instead of dropping is how a
small surface becomes illegible.

| Presentation | Carries | Drops, and why |
|---|---|---|
| Lock Screen Activity | dot, "running on <machine>", title, member counts, elapsed, cost band | nothing — this is the fullest form |
| Dynamic Island **compact** | dot + `dossier` leading, elapsed trailing | **the title**. The mock's caption is explicit: "the compact form drops the title rather than truncating it to nothing". |
| Dynamic Island **minimal** | the dot alone | everything. It is 44×37pt. |
| Dynamic Island **expanded** | machine, dot, title, member counts, elapsed | the cost band — the expanded island is taller than compact but is still glanceable, and the band is one line too many |
| StandBy | machine, dot, elapsed as hero (52px), title, member counts, cost band | nothing; the layout differs, not the content |
| Home small (run) | dot, elapsed, title, machine + cost band | member counts |
| Home medium (budgets) | up to three budget rows, period long label | the run entirely — this family answers "how much is left" |
| Home large | run block, latest report title + one-line summary, domain count, month spend | nothing |
| Accessory circular | elapsed + `RUN` | everything else; 58pt and monochrome |
| Accessory rectangular | `DOSSIER · RUNNING`, title, elapsed + `n of m done` | colour, cost |
| Accessory inline | glyph + `1 running · 12:04` | everything else |
| Mac Notification Centre | run line, machine · panel · cost band, the two tightest budgets | the report block |

`n of m done` on the rectangular accessory is `done` over `running + done +
retrying`, which is a count of members and not a progress percentage.

## 7. Timeline planning — why a widget can show a correct clock without refreshing

WidgetKit's refresh budget is small (tens of reloads a day). The naive design
polls, exhausts the budget, and then shows a frozen clock — which is the
stuck-Live-Activity failure wearing a different hat.

The engine avoids it with one observation: **elapsed time is deterministic from
`startedAt`.** A single reload can therefore emit a *series* of entries whose
elapsed values are already correct for the next half hour, without any new data.

`WidgetTimeline.plan(snapshot:now:family:)` returns:

- entries at 60-second steps for a live run (minute resolution is all any of
  these surfaces render), out to `liveHorizon` (30 min), then a reload;
- **one** entry and a lazy reload when nothing is running;
- a reload pinned to the moment a live run would breach `stallDeadline`, so the
  watchdog gets a chance to fire even on an idle device.

Each entry carries its **own** `staleness`, computed against the snapshot's
`updatedAt` at *that entry's* date — so the entry that renders 20 minutes into
the future knows its underlying data is 20 minutes old and says so. That is the
acceptance criterion "the widget states when its data is stale rather than
showing a stale number as current", satisfied structurally rather than by
remembering to check.

## 8. Acceptance criteria

Traced to the brief's sketch; every one is a test in `DossierKitTests` unless
marked otherwise.

1. An Activity starts when a run starts and ends when it settles — `done`,
   `failed`, `cancelled`, budget refusal, and the stall watchdog.
2. No snapshot and no clock reading produce `.update` for a run past either
   deadline. (The stuck-Activity property, asserted directly.)
3. Compact Dynamic Island shows elapsed and never a percentage, and drops the
   title rather than truncating it.
4. Every accessory reduction is legible from glyph and number; the type carries
   no colour.
5. A snapshot with no runs and no reports produces a useful empty entry in every
   family — "Nothing running / Last landed 41m ago / 3 Macs · 2 ready" — never a
   blank.
6. Timeline plans stay inside the refresh budget: a live run costs one reload per
   30 minutes, an idle one less.
7. Every surface produces a `DeepLink`, and the links round-trip through parse.
8. Mac and iPhone are driven by the same engine — enforced by the extensions
   linking `DossierKit` and holding no timeline logic of their own.
9. Widgets compile for light, dark and tinted/vibrant rendering modes. *(Compile
   and token verification only — see §11.)*
10. `WidgetSnapshot` and `AppCore.StatusSnapshot` decode the same fixture to the
    same values.

## 9. Assumptions, stated

1. **`apps/ios` is a scaffold and this feature builds its first real surfaces.**
   It has one app target, one no-op test, and no dependency on any shared
   package. Wiring `DossierKit` into it, adding the widget extension and the
   Live Activity is therefore in scope, but the *app* stays a scaffold — this
   feature does not build the phone's tabs, which belong to other briefs.
2. **The status file is read from an App Group container.** A widget extension is
   a separate process and cannot read `~/.dossier/status.json` through the app's
   sandbox. `WidgetPaths` resolves the shared container and falls back to the
   app's own path so `swift test` runs with neither.
3. **A paused run holds the Activity rather than ending it.** `paused` is not
   settled; the run can resume. It is still subject to both watchdogs, so a
   pause that is really a death still ends.
4. **`stalled` and `refused-for-budget` are derived, not contract states.**
   `StatusSnapshot.RunState` has neither and this feature does not add them —
   stalled is the watchdog's verdict and refusal is a caller-supplied directive
   raised by `BudgetGuard` before any run exists. No field is added to a contract
   a live sibling owns.
5. **URL scheme is `dossier`,** shared by the Mac and the phone. They are not
   sibling apps competing on one device (BP §18's hazard), and one scheme keeps
   the deep links identical across the engine's two hosts.

## 10. Deferred children, to be filed in the ledger

1. **ActivityKit remote updates (push).** The brief's own open question, and
   almost certainly required: the common case is a run dispatched *from* the
   phone *to* a Mac, so the phone is not the writer. Needs push-to-start tokens,
   an APNs path in `apps/api`, and the token lifecycle. The lifecycle decision
   this feature builds is what such a push would carry.
2. **On-device rendering validation.** Compilation is not a render. Nobody has
   seen a Dynamic Island at its real size, an accessory widget in vibrant
   monochrome, or a StandBy Activity on a charging phone. This is the same class
   of gap `DOS-macos-shell` recorded for the menu bar item, and for the same
   reason: only a human looking at the hardware closes it.
3. **The budget-warning widget as its own family.** The brief asks whether it is
   a family or a mode. Built here as a *mode* of the medium family (which is what
   the mock draws). If a user wants budgets without a run, the medium widget
   already answers it; a dedicated family is a product decision, not a technical
   one.
4. **Interactive widget buttons.** iOS 17+ allows an `AppIntent` button inside a
   widget (stop a run, raise a limit). Nothing in the mocks draws one, so nothing
   is built. Adding one is a design change first.
5. **The committed-spend figure on a stopped card.** The mock's stalled card
   reads *"Stalled after 4m 12s — $0.90 committed is not refunded"*. The money
   clause is **not built**: the status contract carries a cost *band* and no
   committed figure, and turning `~$3–7` into `$0.90` is exactly the quote the
   design forbids. The card states the duration and stops there. Closing it needs
   a `committedCents` field from whoever owns the spend ledger
   (`DOS-run-lifecycle` / `DOS-ledger`), not a change here.
6. **StandBy composition.** iOS scales the Lock Screen presentation itself and
   offers no API to detect StandBy, so the layout is built to scale rather than
   re-composed. Whether the system's scaling lands on the mock's proportions is
   part of (2), on-device validation.

---

## 11. What was verified, and what could not be

**Verified by measurement:**

- The stuck-Activity property, asserted directly rather than inferred from the
  happy paths, and **negative-controlled**: disabling the stall watchdog fails
  `testNoInputEverClaimsARunIsStillGoingPastADeadline` across every run state and
  every age it sweeps.
- The two decoders of the status contract, pinned by a fixture and
  negative-controlled: changing one value in
  `packages/contract/src/status.fixtures.json` fails three tests in each suite.
- The palette against `packages/design-tokens/src/tokens.mjs`, value by value.
- Contrast on `dossier-widgets-mock.html` in **both** schemes, with the theme
  asserted inside the reporting probe, colours rasterised through a canvas, the
  element's own painted background resolved, and a negative control injected in
  the same run. 144 text nodes, **0 failures in each scheme**, control correctly
  reporting 3.95.
  - The first version of that probe reported 18 failures that do not exist: a
    CSS **gradient** paints, and `getComputedStyle(el).backgroundColor` calls it
    transparent, so the walk-up went straight past the mock's dark phone frames
    to the page behind them. The probe now extracts a gradient's colour stops and
    measures against the worst of them.
  - Two further transient failures resolved to the `.breathe` glyph sampled
    mid-animation: its opacity is being animated between 1 and 0.45, so the
    measured ratio depends on when the sample lands. Under the mock's own
    reduce-motion block — which is what a user with Reduce Motion sees — both
    schemes are clean.

**Not verified, and stated rather than implied:**

- **Nothing has been rendered on a device.** The Dynamic Island at its real size,
  an accessory widget in vibrant monochrome, a StandBy Activity on a charging
  phone: all compile, none has been seen. This is the same class of gap
  `DOS-macos-shell` recorded for its menu bar item, and only a human with the
  hardware closes it.
- **No Activity has ever been started.** `LiveActivityDriver` compiles and its
  decisions are tested through `ActivityLifecycle`, but ActivityKit itself has
  not run — an iOS simulator will not present a Live Activity.
- **The App Group is not provisioned.** It needs a Team ID, which the repo
  deliberately does not carry. Until it is, `WidgetPaths` falls back to the app's
  own path, which works for an unsandboxed developer build on one machine and
  not for a shipped one.
- **The typefaces are absent.** `DOS-typefaces` owns it; these views ask for
  `.system(design:)` so the register separation is expressed and the swap is one
  line per call site.

## 12. Integration points for whoever merges this

1. **`DOS-run-lifecycle` is editing `AppCore/StatusSnapshot.swift` right now.**
   That file is one of the two decoders this feature pins to a fixture. If its
   shape changes, `AppCoreTests/StatusFixtureTests` or
   `DossierKitTests/StatusContractTests` will say so at merge — which is the
   fixture doing its job, not a conflict to wave through.
2. **The status contract carries money as `Decimal` dollars**, while
   `DossierKit`, `packages/contract` and every budget rule work in integer cents.
   Both decoders now assert which it is, and the widget converts exactly at the
   boundary. Worth a decision at portfolio level rather than leaving two
   representations in one product.
3. **`latestReport` is read and not yet written.** The large widget needs a
   title, a one-line summary and an independent-domain count. Absence is a normal
   empty state; whoever owns the writer owns emitting it.
4. **`MenuBarState.resolve(_:)` in `AppCore` has no watchdog** and will breathe
   for ever if the writer dies. This feature routes the menu bar through
   `MenuBarBreath` instead and does not modify `AppCore`, because a live sibling
   holds that target. Folding the deadline into `MenuBarState` itself is the
   tidier end state once that branch has landed.
