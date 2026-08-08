# spec-DOS-keys-budgets — provider keys and per-key budgets

**Status:** Ready for Work
**Brief:** `docs/features-to-triage/DOS-keys-budgets.md`
**Master brief:** `docs/features-to-triage/APPS-00-product-brief.md` § Budgeting
**Surfaces:** macos · web · api · (ios via `packages/dossier-kit`)
**Branch:** `feature/DOS-keys-budgets` off `ai/monorepo-and-design-contract`

---

## 1. What this is

Four provider keys is **four independent budgets**, each with its own limit,
its own period and its own warn threshold. Usage accrues against each key
continuously. Every client shows the same position. Warnings fire **on
approach**, over Resend email *and* push, exactly once per threshold per
period. A run whose estimate does not fit the remaining budget is **refused
before the paid call**, and the refusal names the key, the estimate and the
remainder.

The last clause is the reason this feature exists at the size it does. The
engine commits an estimate to its ledger *before* it makes the paid call
(`packages/mcp` behaviour, restated in the brief's Why). A budget that
subtracts after the fact has already failed: the money is gone by the time it
notices. So the budget check is a **precondition of the commit**, not a
reaction to it, and the commit is the only thing that moves the number.

## 2. What the mocks say (authoritative on behaviour)

| Surface | Mock | Section |
|---|---|---|
| macOS Keys & budgets, incl. warned + breached | `dossier-macos-mock.html` | `#keys` |
| macOS budget refusal | `dossier-macos-mock.html` | `#blocked` |
| macOS popover budgets | `dossier-macos-mock.html` | `.pop` Budgets block |
| macOS pre-spend "Before you spend" | `dossier-macos-mock.html` | `#new` |
| iOS Spend tab | `dossier-ios-mock.html` | Spend figure |
| iOS budget push | `dossier-ios-mock.html` | Push notifications figure |
| Web budgets aside + refusal card | `dossier-web-mock.html` | Dashboard aside, `#states` |
| Widget medium — budgets | `dossier-widgets-mock.html` | Medium figure |

Behaviour read off them, verbatim where it is stated:

1. **Three tones, four card treatments.** Normal (`Set` chip, ink meter);
   warned (card border `--warn`, `87% used` chip, amount in `--warn`, a mono
   line naming when the warning went out and what is left); breached (card
   border `--error`, background `--error-wash`, `✕ Over budget` chip, hatched
   meter, a line naming the ceiling date and the reset date, a `Raise limit`
   button); absent (dashed border, `— not set`, `Get a key ↗` + `Add`).
2. **The meter never fills red.** `.meter.over i` is a
   `repeating-linear-gradient` of `--ink` and `--ink-muted` — a hatch. Every
   surface that draws a meter draws it this way: macOS, iOS, web, widgets.
3. **The warn line is per key and is stated on the card**: `Warn at 80% ·
   email + push`.
4. **The refusal is a card, not a toast**, and carries three ways out: `Raise
   the limit`, `Run without OpenAI`, `Wait until 1 Sep`. Its body is
   `Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been
   charged.`
5. **Periods are calendar months.** `$41.20 / $60 · Aug`, `Monthly budget`,
   `refused until 1 Sep`, `Budgets · August`.
6. **The key is never rendered in full.** `sk-••••••••••••••••3f9a`,
   `pplx-••••••••••••••1c07`, `sk-proj-••••••••••4b2e`.
7. **The web surface discloses server-side storage where the keys are**:
   "Keys you supply are stored on our servers so the sandbox can use them.
   Cloud runs only." — on the budgets card, not in a settings page.

## 3. The open questions, answered

The brief left three. Each is answered from the mocks or from a stated
trade-off, not from a guess.

### 3.1 Default warn threshold, and whether it is per key or global

**Per key, defaulting to 80%.** The mock's Gemini card states `Warn at 80% ·
email + push` on the row itself, and `apps/macos`' existing
`BudgetPresentation.warningThreshold` is already `0.8` — set by
`DOS-macos-shell` from the same mock. A global threshold would contradict the
whole premise: a $20 Perplexity budget and a $60 Gemini budget do not want the
same approach distance, and the feature's one-line summary is that these are
independent.

The threshold is stored per budget and constrained to `0.5 ≤ t < 1`. Below a
half the warning is noise; at 1 it is not a warning, it is the breach.

### 3.2 Period semantics

**Calendar month in the account's own time zone, and it is the only period
this item ships.** The mocks say `Aug`, `Monthly budget`, `until 1 Sep`,
`Budgets · August` — four independent statements of a calendar month.

`rolling-30d` and `provider-cycle` are modelled in the contract enum but
`periodWindow()` refuses anything but `calendar-month` with a stated reason,
because a period we cannot render a label for is a period we cannot show on a
card. Shipping the enum without the implementation is deliberate: it fixes the
wire shape now so adding the second period later is not a breaking change, and
the refusal makes the gap loud instead of silent. (CP §6.10: the wire shape is
the thing that must not drift.)

The window is **half-open** — `[start, end)` — so a spend at exactly the
boundary belongs to the new period and cannot be counted twice. The reset
instant is what the breached card's "until 1 Sep" names.

### 3.3 Where keys live for a local-only user with cloud sync off

**In the login Keychain, and nowhere else.** `ProviderKeyStore` writes a
generic password item per provider with `kSecAttrService =
"app.dossier.mac.provider-key"`. Nothing about the key is written to
`~/.dossier/status.json`, to an intent file, or to any log — the status file
carries the **masked display string and the budget position only**, because
that file is a contract read by the shell and by widgets, and a secret in a
world-readable JSON file is a secret that has leaked.

When cloud sync is on, `DOS-cloud-sync` may later sync the *budget* rows. It
must not sync the key material; that is stated here so the sibling feature
inherits the constraint rather than rediscovering it.

## 4. Scope boundaries, stated

**In scope**

- `packages/contract/src/budget.ts` — providers, periods, money, position,
  the pre-spend decision, the warn-transition rule, key masking.
- `packages/dossier-kit/Sources/DossierKit/Budget.swift` — the Swift mirror,
  pinned by tests against the same strings, consumable by macOS *and* iOS.
- `apps/api` — `BudgetsModule`: read, configure, preflight, commit, settle;
  usage store (memory + Mongo); the notification fan-out.
- `apps/web` — `/budgets`, the budgets aside component, the refusal card, the
  Resend template.
- `apps/macos` — `ProviderKeyStore` (Keychain), `KeysBudgetsModel`, the Keys &
  budgets screen, two new intent kinds.

**Out of scope, with the reason**

- **Server-side storage of the key material itself.** The web mock discloses
  it and the cloud path genuinely needs it, but a server-side key vault is a
  key-encryption-key, a rotation story and a compromise-recovery story — it
  belongs with the cloud execution path (`DOS-cloud-sync` / `DOS-auth-billing`),
  not bolted onto a budgets feature. This item ships the API's budget and usage
  ledger and the *masked* display string; `keyStorage.state` on the wire is
  `held-locally` or `absent`, and `held-in-cloud` is declared in the enum with
  no producer. Filed as a deferred child.
- **The iOS Spend tab.** `apps/ios` is one `App.swift`; there is no shell to
  put a tab in. The logic ships in `packages/dossier-kit` so the shell that
  arrives finds it done. Filed as a deferred child.
- **The ledger rows** (`DOS-ledger`), **the credits gate** (`DOS-credits`),
  **the widget timeline** (`DOS-widgets`), **the run that spends the money**
  (`DOS-run-lifecycle`). This item vends the decision those consume.

## 5. Money

**Integer minor units, everywhere, named `Cents`.** No float touches a
currency value in TypeScript. `41.20 + 17.40 !== 58.60` in IEEE 754 and a
budget that is wrong by a cent at the ceiling is a budget that refuses a run it
should have allowed, or allows one it should have refused.

`Decimal` on the Swift side, which is already what `StatusSnapshot.Budget`
uses; the JSON contract is integer cents and the Swift decoder multiplies.
Formatting is one function per side, pinned by tests to the mock's own strings
(`$41.20 / $60.00` on the card, `$41.20 / $60` in the popover — the card pads
to two places and the popover trims a whole number, and both appear in the
mock).

## 6. The pre-spend decision

`decideSpend()` is pure and takes the whole world it needs:

```
in:  { providers: [{ provider, budget|null, spent, committed }],
       estimate: CostBand, requested: Provider[], now }
out: { ok: true, commitments: [{ provider, cents }] }
   | { ok: false, refusals: [Refusal], charged: false, ways-out }
```

Rules, in order:

1. A provider with **no budget** is not blocked. An absent budget is an absent
   ceiling, not a zero one. (`BudgetPresentation.resolve` already takes this
   position for the meter; the decision must agree or the UI and the engine
   disagree about the same key.)
2. The estimate charged against a provider is the **high end of the band**.
   Reserving the low end and then overspending is exactly the failure the
   feature exists to prevent, and the mock's refusal quotes the band
   (`Estimated $3–7`) against the remainder — it is arguing about the top.
3. `remaining = limit − spent − committed`. **Committed-but-unsettled
   estimates count against the budget.** Two runs started forty seconds apart
   must not both fit in the same last $5. This is why `commit` is a separate
   endpoint from `settle`.
4. Refusal if `estimateHigh > remaining`, and the refusal carries `provider`,
   `estimateLow/High`, `remaining`, `limit`, `periodEnd` and `charged: false`
   — the fields the mock's card renders, so no surface has to reconstruct the
   sentence from a code.
5. A refusal lists **every** offending provider, not the first. A panel of
   four keys that fails on two must say so, or the user raises one limit and
   is refused again.

`settle()` replaces the commitment with the actual and never refunds a
committed estimate on failure — the run failed *after* the provider accepted
it, and the mock's failed-run card states exactly that: "$0.90 already
committed is not refunded."

## 7. Warnings: exactly once, per threshold, per period

The brief's acceptance criterion is that crossing the warn threshold sends
**one** email and **one** push, "not one per subsequent run". Modelled as a
latch, not as a comparison against the previous value:

```
BudgetNotice = { periodStart, warnedAt: number|null, breachedAt: number|null }
```

`decideNotice(position, notice, now)` returns `'none' | 'warn' | 'breach'`.
It returns `'warn'` only when `fraction ≥ threshold` **and** `warnedAt` is
null; `'breach'` only when `fraction ≥ 1` **and** `breachedAt` is null. Both
latches clear when `periodStart` moves.

Two consequences worth stating because they are the bugs this shape prevents:

- A budget that goes over, is raised, and goes over again **in the same
  period** does not re-notify. That is deliberate: the person raised the limit
  knowing where they were, and a second identical email is the thing that
  teaches people to filter the sender.
- Crossing warn and breach in a single expensive run emits **both**, in that
  order. They are different facts — "you are close" and "runs are now refused"
  — and the second is actionable in a way the first is not.

The latch is persisted with the usage row and written **in the same update as
the spend that caused it** (CP §6.14: never fire the irreversible side-effect
before the marker can be persisted). The send happens after the write; a send
that fails leaves the latch set and the notice is lost rather than duplicated.
Losing one warning email is a smaller harm than a loop that sends it on every
run, and the position is visible on three clients regardless.

## 8. Design rules this feature is gated on

| Rule | How it is made unbreakable |
|---|---|
| A breached budget is never a filled red bar | The contract's `MeterStyle` has `ink-fill` and `hatched` and **no red case**; the Swift `MeterStyle` already does; the CSS `.meter.over i` is a hatch. Asserted in three test suites. |
| One proof-red filled moment per viewport | The Keys & budgets screen declares **zero** filled-red moments — its buttons are `btn-ghost` and `btn-text` in the mock. The refusal card's primary is also ghost. Asserted by `AccentBudget` in `DesignRuleTests`. |
| Costs are estimate bands, never quotes | `decideSpend` takes `CostBand`; the refusal carries `estimateLow` **and** `estimateHigh`; there is no formatter that renders one number for a range. |
| No fake progress percentages | A budget meter is a *ratio of a known quantity*, not progress — `fraction` is spend over limit and is honest. The rule bites on runs, not budgets; stated here so a reviewer does not read the meter as a violation. |
| `--info` is provenance only | This feature emits no `--info`. |
| Numbers are mono | Every amount, threshold and date on every surface. |

## 9. Acceptance criteria

Traced from the brief's own sketch.

- **A1** Four keys with four different limits and periods track independently:
  a spend on one moves exactly one position.
- **A2** Crossing the warn threshold sends exactly one email and one push;
  five further runs under the ceiling send none.
- **A3** A run estimated above the remaining budget is refused, `charged` is
  `false`, no commitment is written, and the refusal names key, estimate and
  remainder.
- **A4** The position rendered on iOS (via `dossier-kit`) matches the Mac's
  for the same inputs — same fraction, same tone, same formatted pair.
- **A5** A breached budget renders `hatched`, never a filled red bar, on every
  surface that draws a meter.
- **A6** A committed-but-unsettled estimate is counted: two concurrent runs
  cannot both fit in a remainder that only covers one.
- **A7** A key is never returned in full by any read path, never written to
  the status file, and never logged.
- **A8** A period rollover clears both latches and resets `spent` to zero
  without deleting the previous period's ledger.

## 10. Test plan

- `packages/contract` — vitest over `budget.ts`: period windows across a
  month boundary and a leap year, money formatting against the mock's exact
  strings, `decideSpend` for each rule in §6 including the multi-provider
  refusal, `decideNotice` for the latch and the rollover, masking never
  leaking length.
- `apps/api` — the service spec: independence (A1), once-only (A2), refusal
  (A3), concurrency (A6), rollover (A8), and that no endpoint returns key
  material (A7).
- `apps/web` — vitest over the aside's rendering decisions; Playwright over
  `/budgets` for the three tones and the refusal card.
- `apps/macos` — `swift test`: the Keychain store round-trip via an injected
  backend, the screen's accent budget, the masked string, and that
  `KeysBudgetsModel` and the contract agree on tone at the boundaries.
- `packages/dossier-kit` — the parity suite: the same fixture table as the
  TypeScript tests, so the two implementations are pinned to each other rather
  than each to itself (CP §6.10).

---

## 11. Delivered, and what was found on the way

Two defects were found by the tests rather than by review, and both are the
kind that ship silently.

1. **`usdToCents(0)` returned `-0`.** `Math.ceil(0 * 100 - 1e-9)` is negative
   zero, which is not `0` under `Object.is` and propagates as a poisoned zero
   through every comparison and every serialisation downstream.
2. **The two implementations disagreed about a percentage.** `17.40 / 20` is
   `0.869999…` in binary, so `floor(fraction * 100)` yields **86** in Swift and
   **87** in JavaScript. The Mac and the phone would have printed different
   numbers for the same key. Both sides now compute it in exact arithmetic —
   integer cents in TypeScript, `Decimal` in Swift — and the shared fixture
   table is what caught it. That table now carries the provider list as well, so
   `AppCore`'s deliberate restatement of it cannot drift either.

A third thing was found by the contrast sweep and is worth recording as a rule
rather than a fix: **a block that paints its own background must state its own
ink.** Measuring the budgets stylesheet outside the app's `html { color }` rule
produced black-on-dark at 1.14:1 across ten nodes. The stylesheet was correct
inside the app and wrong as a component, and a component that is only legible
because of an ancestor it does not control is one refactor from being
illegible. `.page`, `.card`, `.aside`, `.refusal` and `.empty` now set
`color: var(--ink)` themselves.

## 12. Deferred children

Each needs a brief in `docs/features-to-triage/LEDGER.md`, taken serially
through the orchestrator.

1. **Server-side provider key storage** — the cloud path genuinely needs the key
   material and the web mock discloses it. A key vault is a key-encryption-key,
   a rotation story and a compromise-recovery story; it belongs with
   `DOS-cloud-sync` / `DOS-auth-billing`. The wire already declares
   `keyState: 'held-in-cloud'` with no producer, so adding it is not a breaking
   change.
2. **The iOS Spend tab** — `apps/ios` is one `App.swift`; there is no shell to
   put a tab in. Every rule it needs is in `packages/dossier-kit` and pinned to
   the contract, so the shell that arrives finds the logic done.
3. **The fleet-to-account link** — budget notices currently resolve a recipient
   indirectly, through an account that has claimed reports from the fleet. A
   fleet nobody has claimed reports `unaddressable: true` rather than reporting
   a delivery that reached nobody. `DOS-auth-billing` owns the direct link.
4. **The widget timeline** (`DOS-widgets`) consumes `tightestFirst`; **the
   ledger rows** (`DOS-ledger`) consume the settled figures; **the composer's
   refusal card** (`DOS-run-lifecycle`) consumes `BudgetRefusal` and
   `POST /v1/budgets/commit`. All three are vended here and consumed there.
5. **`rolling-30d` and `provider-cycle`** are on the wire with no
   implementation. `periodWindow` throws `UnsupportedPeriodError` rather than
   falling back to a month, so the gap is loud.
