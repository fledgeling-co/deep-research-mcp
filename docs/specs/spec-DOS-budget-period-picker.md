# spec-DOS-budget-period-picker — one period, and two on the wire that throw

**Status:** In Review · **Priority:** P2 · **Branch:** `feature/DOS-budget-period-picker`
**Surfaces:** contract · api · web · macos · ios
**Brief:** `docs/features-to-triage/DOS-budget-period-picker.md`
**Deferred by:** `DOS-env-hygiene` §9.2, `DOS-keys-budgets` §12.5, `DOS-mac-unrendered-states`

## 1. Outcome, stated first

**No picker ships, and the selectable set stays at one value.** `rolling-30d`
is deferred to a child spec with a named blocker, and what ships here is the
thing that makes both the current state and the deferral *provable*: the
measured matrix below, plus four permanent guards that pin what is today true
only by accident.

The brief offered two branches — "`rolling-30d` gets real window arithmetic
**and** the picker exists, **or** the enum stays at one value". This spec takes
the second, and §4 states the two blockers that decide it. Neither was known
when the brief was written.

The brief's framing — that the risk is a client meeting a period its enum does
not know — turns out **not to be the live risk**. Every client is already
lenient (§3). The throw is server-side, and the blocker is storage.

## 2. The measured matrix

Measured against the tree at `ca032b3`, not assumed. `weekly` stands for any
fourth period a future release might introduce.

| Layer | `calendar-month` | `rolling-30d` | `provider-cycle` | unknown (`weekly`) |
|---|---|---|---|---|
| **contract decode vocabulary** — `BUDGET_PERIODS`, `budget.ts:196` | admits | admits | admits | rejects (zod enum) |
| **API write door** — `selectableBudgetPeriodSchema`, `budget.ts:821` | accepts | **400** | **400** | 400 |
| **API can label** — `periodWindow`, `budget.ts:325` | labels | **throws** | **throws** | throws |
| **macOS** — `BudgetPeriods.window`, `Budget.swift:548` | labels | `nil` | `nil` | not decodable → dropped |
| **macOS enforcement** — `SpendLedger:54,109` | calendar-month | **hardcoded calendar-month** | **hardcoded** | n/a |
| **iOS** — `WireBudget.period`, `Wire.swift:144` | renders | renders | renders | **renders** |
| **web** — `budgets-client.tsx`, `budget-cards.ts` | renders | renders | renders | **renders** |

Read the three client rows together: **all three clients already degrade rather
than throw**, and the two on the wire that "throw" throw on the **server**.

## 3. Why each client is already lenient — and why that is not yet safe

Each client is lenient for a *different* reason, and not one of them is
asserted anywhere. That is the actual exposure.

- **iOS** — `WireBudget.period` is declared `String`, never `BudgetPeriod`
  (`apps/ios/Sources/App/Net/Wire.swift:144`). Any raw value decodes.
- **web** — `apps/web/lib/budgets.ts` `call<T>` ends
  `(await response.json()) as T`: a **cast, not a parse**. No zod schema runs on
  the read path, so `budgetPeriodSchema`'s enum never rejects anything. The page
  renders `periodLabel` / `periodResetLabel` as strings off the wire.
- **macOS** — never decodes `period` from the wire at all. `BudgetLimitStore`
  reads it from local storage behind
  `guard let period = BudgetPeriod(rawValue: row.period) else { return nil }`
  (`BudgetLimitStore.swift:199`), which drops the row rather than throwing.

Every one of those is a property of a declaration that could be "tidied" in a
refactor. Making `WireBudget.period` a `BudgetPeriod` would look like an
improvement and would reintroduce, exactly, the failure
`KeyStorageParityTests` was written for: `DOS-ios-shell` found that one missing
`Decodable` enum case failed the whole `GET /v1/budgets` response and emptied
the entire spend screen. `DOS-mac-unrendered-states` found the same shape —
an unknown `Attention.Kind` degraded the **whole** `StatusSnapshot` to `.empty`.
The `LedgerState` refusal this round is the third instance.

**So the deliverable is the assertion, not the behaviour.** §5.

## 4. Why `rolling-30d` cannot ship in this item

Two blockers, in the order they must be resolved. The first is upstream of the
second, and neither is a UI decision.

### 4.1 `rolling-30d` is semantically undefined, and the two readings differ by an order of magnitude

- **Sliding** — "spend in the last 30 days, ending now". The natural reading of
  the word, and under it `periodWindow(...).start` changes *every instant*. A
  sliding window has no stable `periodStart`, so the usage accumulator does not
  need a migration — it needs a **different shape**: timestamped spend events
  summed over a moving window, rather than one row per period.
- **Anchored** — 30-day cycles from a stored anchor. The arithmetic is easy, but
  it requires a new per-`(fleet, provider)` anchor field with its own provenance
  question (set when? reset on period change?).

A picker that silently picks one of these is *discovering* the semantics rather
than defining them. This fork belongs at the top of the child spec.

### 4.2 Spend is keyed by `periodStart`, so changing a period orphans it

`apps/api/src/persistence/budget.schemas.ts:57`:

```
usageSchema.index({ fleetId: 1, provider: 1, periodStart: 1 }, { unique: true });
```

Spend is read by `usage.find(fleetId, provider, window.start)` and
`listByFleetForPeriod(fleetId, periodStarts)`. Changing a provider's period
changes `periodWindow(...).start`, which changes the key, which means recorded
spend **and open commitments** on the old row are orphaned: the board reports
`$0` spent and a `settle` cannot find its reservation.

That is a **budget bypass** — a person could reset their own spend counter by
toggling the period — and it is precisely what the brief means by "changing a
period mid-window is defined, not discovered".

The obvious cheap migration, carrying the old `periodStart` forward, is not
correct. The old row's spend accrued over calendar-month August; relabelling it
as the first rolling window either counts Aug 1–11 spend against a window that
by its own definition began Aug 12 (over-enforcement, and "spent this period"
becomes a lie in the other direction), or zeroes it — which *is* the exploit,
shipped as designed behaviour. Open commitments are worse: a reservation was
written against the old window key and `settle` resolves it by that key, so the
honest fix is settling by reservation id, decoupled from window keys. That is a
keying redesign, not a migration script, and it has a concurrency case
(a period change racing a reserve/settle) that needs a transaction.

### 4.3 Two surfaces would ship wrong in the same release

- **macOS `SpendLedger`** hardcodes `BudgetPeriods.window(.calendarMonth, …)`
  at `:54` and `:109` and **ignores the stored period**, which
  `BudgetLimitStore` faithfully persists. The moment any provider goes rolling,
  the Mac enforces over the wrong window — refusing or permitting runs against
  a window nobody chose.
- **`apps/api/src/ledger/ledger.service.ts`** hardcodes
  `periodWindow('calendar-month', …)` at `:59, :98, :173` for a **fleet-wide**
  period summary, while periods are **per-provider**. `August 2026 · $58.60
  across 11 runs` is not statable if OpenAI is on `rolling-30d` and Gemini on
  `calendar-month`. That contradiction belongs to `DOS-ledger`'s contract, not
  to this item's.

`rolling-30d` + picker is therefore a three-surface release (contract + api +
macOS) carrying a dependency on `DOS-ledger`'s definition of the headline. That
is not a P2. Declining it is the finding, not a shortfall.

## 5. What ships

Four guards. Each converts something currently true-by-accident into something
a test fails on.

1. **Contract — the write door can never admit a period the server cannot
   label.** `SELECTABLE_BUDGET_PERIODS ⊆ {p : periodWindow(p) does not throw}`,
   and `SELECTABLE ⊆ BUDGET_PERIODS`. This makes `UnsupportedPeriodError`
   *provably* unreachable through the API rather than argued-unreachable.
2. **Persistence — the storage layer refuses to store an unlabelable period.**
   The Mongoose `period` field is constrained to `SELECTABLE_BUDGET_PERIODS`.
   Every `periodWindow` call site in `budgets.service.ts` (`:100, :266, :340,
   :446`) and `admin.service.ts:480` reads `doc.period` — *stored data* — so the
   throw's reachability set includes the database, not only the write door. The
   schema constraint closes the gap between "no write path can store it" and
   "no read path can throw on it".
3. **Per-client decode proof.** One test per client feeding a period that
   client has never seen, asserting it degrades rather than throws (§6).
4. **The macOS enforcement coupling is pinned.** A test asserts that
   `SELECTABLE_BUDGET_PERIODS` has exactly one member *and names
   `SpendLedger`'s hardcoded window as the reason*, so the second period cannot
   be added without the Mac's enforcement gap failing a gate.

### Out of scope, stated

- No picker on any surface. The macOS mock's own words —
  `resets 1 Sep · the only period a budget can be written against`
  (`design/mocks/html/dossier-macos-mock.html:700`) — remain accurate and are
  **not edited**.
- `periodWindow` keeps throwing. `DOS-keys-budgets` §3.2 is right that a silent
  monthly fallback hides the gap, and containment machinery for a throw that
  guards 1 and 2 now make unreachable would be building for a state that cannot
  occur. The residual — a direct database write, which no application-layer
  constraint can prevent — is recorded here rather than coded against.
- `provider-cycle` stays unsupported and stays loud, per the brief. No provider
  API here exposes a cycle, and inventing one from a signup date would be a
  guess presented as a billing period.
- Costs stay estimate **bands** (DESIGN.md). Nothing here touches estimate
  presentation.

## 6. The decode proof, per client

Each test feeds a decoder a period value that is not in its vocabulary and
asserts the surface still resolves.

| Client | Test | Unknown value reaches | Asserted outcome |
|---|---|---|---|
| iOS | `NetworkingTests.testABudgetsResponseWithAnUnknownPeriodStillDecodes` | `WireBudget.period` via `GET /v1/budgets` | whole response decodes; row's pair + meter still resolve |
| macOS | `BudgetLimitStoreTests.testAnUnknownStoredPeriodKeepsTheCeilingAndDropsOnlyTheEditorState` | `BudgetPeriod(rawValue:)` from local storage | **the ceiling survives** — `limits()` returns both rows and never reads the period; only `stored(for:)` (the editor's reopen state) goes nil, and its neighbour is untouched |
| dossier-kit | `BudgetTests.testTheRawEnumThrowsOnAnUnknownPeriodWhichIsWhyTheWireCarriesAString` | `BudgetPeriod(rawValue:)` and a `Decodable` holding it | `rawValue:` is nil and the *decoder* throws `dataCorrupted`, with the iOS `String` choice named as the consequence |
| web | `budget-cards` render test | `BudgetRow.budget.period` through the cast path | card renders; reset label comes off the wire unchanged |

The iOS test is a direct sibling of
`testABudgetsResponseWithASyncedKeyDecodes` (`NetworkingTests.swift:174`),
which exists because that exact decode failure shipped once.

## 7. `periodResetLabel` width

`spendRefusalSchema.periodResetLabel` and `budgetRowSchema.periodResetLabel` are
`z.string().max(20)` (`budget.ts:491`, `:805`). `calendar-month` produces
`1 Sep` — five characters, ample headroom.

This is noted because it constrains the deferred work rather than this item: a
sliding `rolling-30d` has no fixed reset date, so its natural label is a
*duration* ("last 30 days", 12 chars) while its reset label would have to be a
moving date (`11 Sep`, 6). Both fit 20. **The cap is not what blocks the second
period** — §4 is — and the child spec should not spend time on it.

## 8. Deferred children

- **`DOS-budget-rolling-window`** (new, P3). Must open by choosing sliding vs
  anchored (§4.1); then design the usage-key migration and reservation
  settlement (§4.2); then close the two hardcoded-period surfaces (§4.3); then
  the picker and the mock. Depends on `DOS-ledger` for the fleet-wide period
  headline under heterogeneous per-provider periods.

## 9. What the guards caught on their first run

Guard 2 failed nine cases in `apps/api/src/persistence/budget.stores.contract.ts`
the first time it ran, and **the fixture was the thing that was wrong**. It
declared:

```
period: 'monthly' as BudgetDoc['period'],
```

`'monthly'` is in neither `SELECTABLE_BUDGET_PERIODS` nor `BUDGET_PERIODS`. The
`as` is what let it through — a widening cast on a literal defeats exactly the
check the union type exists to perform — so the shared store contract had been
proving that both adapters faithfully round-trip a period no client can decode
and no read path can label.

This is the negative control CLAUDE.md asks for ("prove an instrument can
produce both answers before believing either"), and it arrived unbidden: the
guard has now produced both answers rather than only the green one. Fixed to
`'calendar-month'`.

**Adjacent, reported rather than fixed:** the same fixture forces
`keyState: 'not-provided'`, likewise outside `keyStorageStateSchema`. Nothing
fails on it because `keyState` carries no Mongoose enum, and it belongs to the
key-state vocabulary rather than to periods.

## 10. Progress

Implemented on `feature/DOS-budget-period-picker`. Gate evidence in the run
report; every count moved by exactly the tests this item adds (api +2,
contract +3, web +4, dossier-kit +1, macOS +1, iOS +1 per destination).

Out-of-family review: **codex opted out (ORCHESTRATOR.md
`external-model-clis: off`) → claude**; the scope call in §4 was put to
`claude-fable-5` at high effort with the measured evidence, which agreed with
the deferral and contributed §4.1's sliding-vs-anchored framing and §5's
guard 2 (the stored-data pin).

### A gate observation, for whoever hits it next

`apps/ios/scripts/gate.sh` discovers its simulator by taking the **first**
available iPhone (and iPad) from `simctl`. That is deterministic, so every
concurrent runner picks the *same* device: with five `ios/scripts/gate.sh`
processes live on this machine, this item's `xcodebuild test` accumulated
**5 seconds of CPU in 30 minutes of wall clock** and its log did not advance a
line. It is a contention deadlock rather than a defect, and the gate also runs
`xcodebuild test` twice per destination (once piped to `grep` for the counts,
once for the exit status), so a contended run pays it four times.

Re-targeted at an uncontended simulator the same tests pass in seconds. Worth a
`DOS-ios-gate-simulator` child if the fleet keeps running iOS gates in parallel.


### 9.1 Two things the build found that this spec had predicted wrong

Recorded because both make the delivered guards stronger than §5 and §6
described, and a spec that quietly diverges from its own implementation is the
next reader's trap.

**The Mac degrades better than §6 predicted.** The table said an unknown stored
period would leave `stored(for:)` nil "and other providers unaffected", which
implied the row was lost. It is not: `limits()` never reads the period at all,
so **both ceilings keep being enforced** and only the settings editor's reopen
state for that one provider is dropped. The distinction is the one that
matters — an unrenderable period must not *disarm a budget*, and that is now
what the test is named for and asserts.

**Guard 2 came with its own negative control, unplanned.** Adding the Mongoose
`period` enum failed nine cases in `budget.stores.contract.ts`, and the fixture
was the thing that was wrong: it declared `period: 'monthly' as
BudgetDoc['period']`, a value in neither `SELECTABLE_BUDGET_PERIODS` nor
`BUDGET_PERIODS`. A widening cast on a literal defeats exactly the check the
union type exists to perform, so the shared store contract had been proving
that both adapters faithfully round-trip a period no client can decode and no
read path can label.

That failure was re-run deliberately after the fix, to prove the guard produces
both answers rather than only the green one: restoring `'monthly'` fails **9 of
36** cases in `budget.stores.mongo.spec.ts` and **none** in the memory twin,
which is the correct asymmetry — only the Mongoose adapter carries the schema.

**Adjacent, reported and not fixed:** the same fixture forces `keyState:
'not-provided'`, likewise outside `keyStorageStateSchema`. Nothing fails on it
because that field is unconstrained in the Mongoose schema. It belongs to the
key-state vocabulary rather than to periods, and closing it means deciding
whether `keyState` gets the same enum treatment — a separate call, and a
candidate for `DOS-budget-rolling-window` or its own item.

