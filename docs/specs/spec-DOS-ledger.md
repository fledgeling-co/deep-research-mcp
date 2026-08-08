# spec-DOS-ledger — balance, usage, and a transaction list that says what it bought

**Status:** In review
**Brief:** `docs/features-to-triage/DOS-ledger.md`
**Master brief:** `docs/features-to-triage/APPS-00-product-brief.md` § The ledger is legible
**Surfaces:** macos · web · api · contract · dossier-kit — (ios deferred, see §4)
**Branch:** `feature/DOS-ledger` off `ai/monorepo-and-design-contract`
**Builds on:** `DOS-keys-budgets` (merged `a4f5527`) — the budget model is
extended here, never forked.

---

## 1. What this is

Every client shows **balance, usage and the transaction list**, and every
transaction row carries the run's **AI-generated title and one-line summary**.
A bare amount and a timestamp is not an acceptable row.

The consequence is the feature. If a row must carry a label, then the label
must exist at the moment money moves — which puts title generation on the
**billing path**, not only on the reports list. `DOS-reports` already requires
`title` and `summary` on a published report; that is the end of the run. A
charge is committed *before* the paid call and *before* anything is published,
so a ledger that reads its labels from the reports collection would show
unlabelled rows for exactly the runs a user most wants to understand: the one
running now, the one that failed, the one they cancelled.

So the label travels with the charge. `commitRequestSchema` gains a required
`label`, and there is **no code path that records a charge without one**. That
is the acceptance criterion "none shows a bare amount" made structural rather
than reviewed — the same discipline `MeterStyle` uses to make the no-red-bar
rule unrepresentable.

## 2. What the mocks say (authoritative on behaviour)

| Surface | Mock | Section |
|---|---|---|
| macOS | `dossier-macos-mock.html` | `#ledger`, lines 658–695 |
| iOS | `dossier-ios-mock.html` | Spend tab, lines 319–344 |
| web | `dossier-web-mock.html` | **absent** — nav carries `Spend`, no screen. Mocked here first (§2.3). |

### 2.1 The macOS Ledger, read literally

A window section headed `Ledger` / "Every transaction is labelled with what it
bought", then a period bar and four rows:

```
August 2026                                    $58.60 across 11 runs
──────────────────────────────────────────────────────────────────
Vector DB memory claims, vendor by vendor                    $4.10
Five vendors publish memory figures at 10M vectors; two are
corroborated outside their own docs.
8 Aug 14:09 · gemini max · panel of 5
```

Four facts fall out of those four rows and each one is a rule:

1. **Three lines per row, plus a right-aligned mono amount.** Title in sans at
   `.sm` weight 500; summary in `--ink-muted` at `.xs`, truncated to one line;
   a mono `.xs` `--ink-faint` meta line; amount mono, right, 70px column.
2. **The free-panel row is `$0.00` in `faint`, not hidden.** Its meta reads
   `2 Aug 16:20 · free panel · 4 CLIs`. A run that cost nothing is still a run
   the user did, and hiding it makes the count in the header wrong.
3. **The cancelled row keeps its money.** `29 Jul 11:02 · cancelled`, amount
   `$0.90`, and the *summary* is what explains it: "Cancelled after 4 minutes —
   the estimate already committed is not refunded." The amount is not
   struck-through, not zeroed, not faint.
4. **The header counts more runs than the list shows** — `$58.60 across 11
   runs` above four rows. The total is over the whole period; the list is a
   page of it.

### 2.2 The iOS Spend tab, read literally

`Balances` (three budget meters, already built by `DOS-keys-budgets`) then
`Transactions` (two rows: title, summary, amount). **No meta line** — the phone
drops it for width. Same data, one fewer line, which is a rendering decision
and not a different ledger.

### 2.3 The web has no Spend screen and needs one first

The web mock's nav carries `Spend`, and `/budgets` implements it — balances and
budgets, no transactions. `INDEX.md` does not list a web ledger screen at all.

Per the fleet rule ("a screen the mocks do not carry needs a mock first"), the
web Spend screen is **mocked before it is built**, as slice 1: the existing
`/budgets` board gains a `Ledger` section beneath it, structured exactly as the
iOS Spend tab is — balances above, transactions below — because that is the
composition the design contract already sanctions for this pair of things. The
web keeps the macOS meta line; it has the width.

## 3. The open questions, answered

### 3.1 What labels a run whose title generation itself failed

**A label is required, so a failure must still produce one.** `RunLabel` carries
a `provenance` discriminant with three cases and no fourth:

| Provenance | When | Title | Summary |
|---|---|---|---|
| `generated` | the model produced both | the model's | the model's |
| `provisional` | charge committed before generation returned | first clause of the question, trimmed | "Summary pending — this run's label is provisional." |
| `unavailable` | generation ran and failed | first clause of the question, trimmed | "The title for this run could not be generated." |

`provisional` is the normal case at commit time and is **expected to be
replaced**: `PATCH`ing a settled entry's label upgrades `provisional` →
`generated`. `unavailable` is terminal and is *stated on the row*, because a
row silently showing the question back at the user, dressed as a title, is the
opaque debit this feature exists to abolish.

`labelFromQuestion(question)` is total: it never returns an empty title, and
every entry point that could record a charge without a model label routes
through it. That is what makes "none shows a bare amount" checkable.

### 3.2 Whether the ledger reconciles against provider consoles

**It does not, and it says so.** Every surface renders one sentence, from one
constant in the contract:

> Dossier's own committed and settled figures. Your provider's console is the
> billing record and may differ.

Two reasons this is the right answer rather than a cop-out. First, we cannot
reconcile: provider consoles are not exposed to us for four of the five
providers, and a number we cannot verify must not be presented as verified.
Second, the numbers genuinely differ and the difference is structural — we
charge the estimate band's **high end** at commit (`decideSpend`, merged) and
settle to actuals only when a run reports them, so an unsettled run reads
higher here than at the provider. Stating the basis makes that legible. Hiding
it turns a known discrepancy into a support ticket.

The sentence lives in `packages/contract` as `LEDGER_BASIS_NOTE`, so three
clients cannot each invent a different one — the same reason `noticeCopy` is
one function.

## 4. Scope boundaries, stated

**In:** `packages/contract` (the ledger vocabulary), `packages/dossier-kit`
(the Swift mirror, fixture-pinned), `apps/api` (record, amend, cancel, read),
`apps/web` (the Spend screen's ledger), `apps/macos` (the Ledger section), and
the web mock the last of those needs.

**Out, and why:**

- **iOS.** `apps/ios` is a bare `App.swift` with a `ContentView` reading
  "Scaffolded and ready." — no tokens, no networking, no tab bar, and no
  dependency on `dossier-kit`. There is no `DOS-ios-shell` counterpart to
  `DOS-macos-shell` in the ledger. Building the Spend tab here means building
  the iOS app, which is a different item at a different size. Deferred as a
  child (§12) — and the deferral is cheap *because* the model is mirrored into
  `dossier-kit` now, so what remains for iOS is a view over a tested model.
- **Credits.** "Balance" in this feature means the budget position — spend
  against limit, per key, which `DOS-keys-budgets` already computes and every
  client already renders. A prepaid credit balance is `DOS-credits`, is gated
  to cloud subscribers, and inventing one here would put a balance on the
  screen of a free user who cannot have one.
- **Generating the title.** The *generation* is the run's job
  (`DOS-run-lifecycle` / `/dossier-report`). This feature requires it, carries
  it, and defines what happens without it. It does not call a model.
- **Export of the ledger.** `DOS-exports`.

## 5. The transaction, and what it may be

```ts
type LedgerState = 'committed' | 'settled' | 'cancelled';
```

Three states and no fourth, matching what money actually does:

- **`committed`** — the estimate's high end is reserved, the run is in flight.
  The amount is real: it is subtracted from the budget's remainder and it
  refuses other runs.
- **`settled`** — reconciled to actuals. A free-panel run settles at `0`.
- **`cancelled`** — the run stopped; the commitment stands. The merged
  `UsageStore.settle` contract already says so ("never refunds on failure"),
  so this state records what the ledger already does rather than adding a rule.

**A ledger amount is a fact, never a band.** DESIGN.md's "costs are estimate
bands, never quotes" governs the moment *before* spend — the composer's cost
card, the refusal. Once committed, a specific number of cents has been
reserved against a specific budget, and rendering that as `~$3–7` would be the
opposite failure: vagueness about money already taken. The two rules do not
conflict, they partition on the commit boundary, and this sentence exists
because the next reader will be tempted to "fix" the ledger into bands.

**A `committed` row does not get the terminal block or the pulsing dot.** Those
belong to the run surface, where a run is actually executing. The ledger's
in-flight row is a hairline `committed` chip and nothing else — the dark block
metastasising is the risk DESIGN.md's own self-critique names.

## 6. The label on the billing path, structurally

`commitRequestSchema` (merged, `packages/contract/src/budget.ts`) gains one
required field:

```ts
export const commitRequestSchema = preflightRequestSchema.extend({
  runId: z.string().min(1).max(64),
  label: runLabelSchema,   // NEW — required
}).strict();
```

Required, not optional. An optional label makes the unlabelled row
representable and the acceptance criterion becomes a review item again. Every
caller has a question to hand at commit time, and `labelFromQuestion` turns a
question into a valid label without a model call, so "I have nothing to put
here" is never true.

**This is a wire change to a merged schema and it is a merge hazard.**
`DOS-run-lifecycle` is in flight on a sibling branch and is the natural caller
of `commit`. Called out in the ready-to-merge report and in §12.

## 7. Reading it

`GET /budgets/ledger?cursor=&limit=` returns:

```ts
type LedgerPage = {
  entries: LedgerEntry[];
  /** Whole-period totals — the header's "$58.60 across 11 runs". */
  summary: { periodLabel: string; longLabel: string; totalCents: Cents; runCount: number };
  /** Opaque; null at the end. Keyset on (at, runId), never an offset. */
  nextCursor: string | null;
  basisNote: string;
  now: number;
};
```

The summary is computed over the whole period rather than over the page, which
is what makes the mock's "11 runs" above four rows correct rather than a bug.

Cursors are untrusted input (CP §6.3): one `encodeCursor`/`decodeCursor` pair
in the contract, validated, and a malformed cursor is a **400 with a stated
message**, never a 500 from `new Date(garbage)`.

## 8. Design rules this feature is gated on

| Rule | How this feature satisfies it |
|---|---|
| One proof-red **filled** moment per viewport | The ledger has **no** filled red. It is a list of hairline-ruled rows; the Spend page's one red moment is already spent by the budget board's primary action. |
| A breached budget is never a filled red bar | Unchanged — the ledger renders no meters of its own; it reuses the merged `MeterStyle`. |
| No fake progress percentages | A `committed` row shows a chip, not a bar. |
| Costs are estimate bands | Partitioned at the commit boundary — §5. |
| Dark terminal block only where a run executes | The ledger is paper. §5. |
| Numbers mono, chrome grotesk, reading serif | Amount, meta line and period total are mono; title and summary are sans. The ledger is chrome, not the reading register. |
| `--info` is provenance only | Not used. The label's `provenance` field is a data concept and is **not** rendered in `--info`; an `unavailable` label states itself in words. |

## 9. Acceptance criteria

- **A1.** Every priced row renders a title and a summary. No render path
  produces a row with an amount and a timestamp alone.
- **A2.** A cancelled run appears with its committed cost and is stated as
  cancelled.
- **A3.** A free-panel run appears at `$0.00`, not hidden, and is counted in
  the period's run count.
- **A4.** macOS and web render the same account's ledger identically in
  content — same order, same amounts, same meta parts — because both derive
  from one shared formatter.
- **A5.** A charge cannot be recorded without a label: the type refuses it and
  a test asserts the refusal.
- **A6.** A run whose title generation failed appears with a stated
  `unavailable` label, never blank and never a raw question masquerading as a
  title.
- **A7.** The basis sentence appears on every surface that shows a total.
- **A8.** A malformed cursor yields 400, not 500.
- **A9.** The period summary counts every entry in the period, not the page.
- **A10.** Swift and TypeScript produce byte-identical formatted rows for the
  shared fixture table.

## 10. Test plan

- **Contract** — label totality (`labelFromQuestion` never empty, for empty
  string, whitespace, 5,000 chars, and a question that is one long word);
  state/amount rules; meta-part assembly for all four mock rows verbatim;
  cursor round-trip and rejection of malformed input; the fixture table.
- **dossier-kit** — the same fixture table, asserting identical output. This is
  the check that caught a real cross-language percentage bug in
  `DOS-keys-budgets`; it earns its keep.
- **api** — commit writes an entry; settle amends it; cancel keeps the money;
  the period summary counts across pages; pagination is stable under insert;
  an unlabelled commit is a 400.
- **web** — the ledger section renders all four mock row shapes; empty state;
  the basis note.
- **macOS** — the section's presentation model, including that a `committed`
  row yields no terminal-block style and no meter.

## 11. Delivered, and what was found on the way

**One correction to §6 and §7, made during implementation.** The spec said the
engine and panel would travel separately from the commit, in their own record
request. That was wrong and the code does not do it: a separate "now record the
transaction" call opens a window in which money is reserved and nothing says
what for, and every failure inside that window — a dropped connection, a
crashed worker, a retry landing only the first half — produces exactly the
unlabelled debit this feature exists to abolish. `commitWithRunRequestSchema`
carries the label, the engine and the panel, and `BudgetsService.commit` writes
the row in the same method that moves the number. The shape makes the window
unreachable rather than making it rare.

Five defects found, four of them in things that were already green:

1. **A period heading computed its year in UTC from a zoned period start.**
   Auckland's January period begins at `2025-12-31T11:00Z`, so the January 2026
   ledger would have been headed *January 2025* — wrong once a year, on the one
   screen where a person is reconciling money. Fixed with `ledgerLongLabel`,
   which reads the year in the account's own zone.

2. **`--hilite` was missing from three dark blocks** (web, iOS, iPadOS). The
   light yellow inherited into dark and the annotated quote in each
   published-report frame rendered near-white ink on `#FDE484` at **1.08:1**.
   The macOS mock has had the right values since the dark repair; the deferred
   fix list for the others named `--ink-faint` and the three `*-ink` tokens and
   stopped there. It survived both earlier dark sweeps for the documented
   reason — `--hilite` is an `oklch()` value and those sweeps could not read
   one, so the pair was dropped rather than measured.

3. **The contrast probe's own first draft was wrong twice**, and the negative
   control is what surfaced both. Chromium serialises `oklch(58% 0.17 27)` back
   as `oklch(0.58 0.17 27)`, so reading `ctx.fillStyle` and pulling numbers out
   of it yields `rgb(0.58, 0.17, 27)` — very nearly black. Every red element
   then measured about 1.1:1. The fix is to genuinely rasterise: paint a 1×1
   canvas and read the pixel back. Separately, the mocks put
   `transition: all .18s` on every button, so measuring immediately after
   flipping `data-theme` returned each element's *previous* colour against its
   new background — that alone produced **eleven false failures** against
   `dossier-macos-mock.html`, a file this feature never touched. Transitions
   are now settled before anything is measured.

4. **A merged budget test had been weakened by this change.** `requires a run
   id on a commit` asserted a rejection that, once `label` became required,
   would have passed even if `runId` had been made optional. It now supplies a
   valid label so it isolates the thing it names, and asserts the accepting
   case too.

5. **`--error-ink` and `--info-ink` were undefined in the web mock's light
   `:root`.** Only `--warn-ink` was carried across in the dark repair, so any
   light-mode `var(--error-ink)` silently fell through to inherit. The Spend
   screen's meters are its first use, which is what surfaced it.

**Recorded, not fixed** — different rules, in files this feature does not own:

- `dossier-ios-mock.html` hard-codes `#6E7278` on `.ap` (the push-notification
  rows), which is the exact `--ink-muted` value DESIGN.md retired. Measures
  **4.32** on `#F2F2F2`. One line, but a different rule from the one above.
- `dossier-widgets-mock.html` draws Lock Screen and StandBy widgets as white
  text on `--paper-deep`, standing in for a photo wallpaper. Sixteen nodes
  measure 1.18. Almost certainly a simulation artifact rather than a product
  defect, but the stand-in should be dark so the sweep means something.
- The `dossier.` wordmark's proof-red full stop measures **3.96** on dark paper
  and **3.66** on dark shade. It is a logotype, which WCAG 1.4.3 exempts, and
  DESIGN.md already records those two numbers as non-text values. Excluded from
  the sweep by element role — never by colour, which is the mistake that hid a
  real failure here twice.

## 12. Deferred children

Filed as briefs, taken serially through the orchestrator.

1. **`DOS-ios-shell`** — the iOS app proper (tabs, tokens, networking,
   `dossier-kit` dependency). The Spend tab's ledger is a view over the model
   this item mirrors.
2. **Ledger export** — folded into `DOS-exports`.
3. **Provider-console reconciliation** — only reachable if a provider exposes
   a usage API; recorded as out of scope with its reason, not as a gap.
