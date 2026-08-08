# spec-DOS-credits — a balance that only exists where we front the spend

**Status:** In review
**Brief:** `docs/features-to-triage/DOS-credits.md`
**Master brief:** `docs/features-to-triage/APPS-00-product-brief.md` § Commercial model
**Surfaces:** contract · dossier-kit · api · web · macos — (ios deferred, see §9)
**Branch:** `feature/DOS-credits` off `ai/monorepo-and-design-contract`
**Builds on:** `DOS-keys-budgets` (merged `a4f5527`) and `DOS-ledger` (merged
`98a27cb`). The money model is **extended** here, never forked.
**Depends on:** `DOS-auth-billing` for the entitlement and for the payment
producer. Not merged at build time — §3 states the two seams and neither
invents a second check.

---

## 1. What this is

A purchasable credit balance for users who would rather not manage provider
keys, spending **our** provider accounts. Because it is our money being fronted,
and we only front it in the cloud, **only cloud subscribers can add credits**.

Four sentences from the brief carry the whole design, and each becomes a
structural property rather than a reviewed one:

| Brief line | Made structural as |
|---|---|
| A non-subscriber sees **why**, not a disabled control | `CreditsView` is a union on `access`; the not-entitled arm **requires** a reason sentence, so a gated view with no explanation is unrepresentable (§4) |
| Credits are spent **only when no key of the user's covers the run** | `decideFunding` routes per provider *before* any spend decision: a key of either kind pays for itself under its own budget, and only a **cloud** run on an unkeyed provider reaches the balance (§5) |
| A run part-way through a balance running out **fails safe, with the committed amount stated** | The estimate's **high end** is committed against the balance before the paid call, exactly as a budget commits; the shortfall shape carries `committedCents` and its sentence (§6) |
| Credit purchases appear in the **same ledger** as run costs | `ledgerEntrySchema` becomes a discriminated union on `kind`; a purchase is a second arm of the merged row type, not a second table (§7) |

## 2. What the mocks say (authoritative on behaviour)

| Surface | Mock | Section |
|---|---|---|
| macOS | `dossier-macos-mock.html` | `#credits`, lines 697–723 — **complete** |
| iOS | `dossier-ios-mock.html` | `Credits left $24.80` on the composer's estimate card, line 196 — one line, no screen |
| web | `dossier-web-mock.html` | the `No keys` refusal card offering `Add credits`, lines 500–505 — **no credits surface**. Mocked here first (§2.3) |
| iPadOS / widgets | — | absent, and deliberately not added |

### 2.1 The macOS Credits section, read literally

Two cards side by side under a section note that states the gate in prose:

```
Credits                     For users who would rather not manage keys at all.
                            Gated to cloud subscribers.

Balance                              ┌ Not subscribed ──────────────┐
$24.80                               │ Credits need a cloud         │
≈ 8–24 fast runs, or 3–8 max runs    │ subscription, because they   │
                                     │ spend our provider accounts  │
[+ $25] [+ $50] [+ $100]             │ rather than yours.           │
─────────────────────────────────    │ Web          $12 / mo        │
Credits are spent only when no key   │ App Store    $13.80 / mo     │
of yours covers the run.             │ The App Store price carries  │
                                     │ Apple's cut. One subscription│
                                     │ entitles you on every surface│
                                     │ [ See plans ]                │
                                     └──────────────────────────────┘
```

Eight facts fall out, and each is a rule the build honours:

1. **The gate is prose, twice** — once in the section note, once in the card.
   Neither is attached to a control. The brief's "not just a disabled control"
   is therefore satisfied even when the top-up buttons are absent entirely.
2. **The balance is mono at 32px**, the largest number in the product. It is a
   fact, so it is exact (`$24.80`), never a band.
3. **The runs estimate under it IS a band**, because it is a prediction about
   future spend, and DESIGN.md's "costs are estimate bands, never quotes"
   governs everything before spend. Deriving it from the same `$1–3` / `$3–7`
   bands the composer shows is the only way the two screens agree — and doing
   so corrects the mock, which writes `≈ 6–24 fast runs`. Its max half is
   exactly derivable (`⌊24.80/7⌋ = 3`, `⌊24.80/3⌋ = 8`) and its fast half is
   not: `~$1–3` gives **8**, not 6. A hand-written figure that cannot be
   reproduced from the product's own bands would be wrong for every balance but
   one, so the rule wins and the mock is fixed in the same change.
4. **Three top-up amounts, and the largest is the one filled red.** That is the
   viewport's single proof-red filled moment. The two smaller ones are ghost.
5. **`See plans` is `btn-primary`, not `btn-red`** — on the gated frame the red
   moment is not spent on the upsell.
6. **Both prices are disclosed on both surfaces.** `$12` web and `$13.80` App
   Store, with the sentence naming Apple's cut and the one-entitlement rule.
   `13.80 = 12 × 1.15`, which is APPS-00's stated +15%.
7. **The spend rule is stated on the balance card itself** — "Credits are spent
   only when no key of yours covers the run" — under a hairline, in `--ink-muted`
   at `.xs`. It is not a tooltip and not a settings note.
8. **No meter, no bar, no terminal block.** A credit balance is not a budget: it
   has no ceiling and no period, so a meter would be a fabricated denominator.

### 2.2 What the macOS mock draws that is NOT the whole story

The mock draws the balance card and the gate card **together**, side by side,
because a mock's job is to show every state at once. The product shows one:

- entitled → the balance card, alone;
- not entitled → the gate card, alone, and **no balance and no top-up buttons**.

Showing a `$0.00` balance to somebody who cannot have one is the disabled
control the brief forbids, wearing a different hat.

### 2.3 The web mock had no credits surface, so one was drawn

`design/mocks/html/dossier-web-mock.html` carried a `No keys` refusal card whose
second button reads `Add credits`, and nothing anywhere drew what that button
opens. That is the same gap `DOS-ledger` found when the nav had carried `Spend`
since the first web mock with no screen behind it — the kind that survives
because every frame around it looks finished.

A **Credits panel on the Spend screen** was added rather than a sixth nav item,
for two reasons that are both in evidence rather than taste. The web mock's nav
is five items (`Research · Reports · Spend · Devices · Settings`) on all three
frames that draw it, so a sixth would be inventing navigation the design
contract does not carry. And APPS-00 § The ledger is legible says every client
shows "balance, usage and the transaction list" on one surface — the credit
balance *is* a balance, and the purchases are already in that transaction list.

Two frames were added, one per access state, immediately above the per-key
`Balances · August` board:

- **entitled** — `Credits $24.80`, the runs band, three top-up buttons, the
  spend-rule sentence;
- **not subscribed** — the same panel headed `Not subscribed`, carrying the
  reason, both prices and `See plans`, with no balance and no top-up.

The panel sits **above** the per-key cards because credits answer "can I run at
all", which is prior to "how much is left on the Gemini key".

## 3. The two seams into `DOS-auth-billing`, neither of them a second check

`DOS-auth-billing` is unmerged and building in a sibling worktree. This item
needs two things from it and invents neither.

### 3.1 Entitlement — the port already exists, so it is consumed

`apps/api/src/pairing/ports.ts` already declares, from `DOS-pairing`:

```ts
export type CloudEntitlement = { available: boolean; unavailableReason: string | null };
export interface Entitlements { forFleet(fleetId: string): Promise<CloudEntitlement>; }
```

with the doc comment "`DOS-auth-billing` owns creating an entitlement; this item
only renders the fleet entry derived from one". **That is the check, and this
item uses that one.** A `CreditsService` that asked its own question — a
`subscriptions` collection read, a second `isSubscribed` helper — would be the
second entitlement check the brief explicitly forbids, and the two would
disagree the first time a refund landed.

The one thing added is a **default reason**. `unavailableReason` is nullable on
the port, and a null reason rendered into the gate card would produce the
unexplained gate the brief forbids. `CREDITS_GATE_REASON` is the fallback
sentence, taken verbatim from the mock, applied when the port returns null.

### 3.2 Payment — a port declared here, with no producer, and it grants nothing

Credits are bought with money, which is Stripe on the web and a StoreKit 2
**consumable** on iOS. Both belong to `DOS-auth-billing`. This item therefore
declares `CreditPayments`, an API port with exactly two operations, and wires
the in-memory adapter the tests drive:

- `startTopUp(...)` → a `TopUpHandoff` (a checkout URL, or a stated refusal);
- nothing else. **Credits are granted only by `grantFromPayment`**, which the
  API exposes to a verified payment webhook and to nothing else.

With no provider configured, `startTopUp` returns
`{ ok: false, reason: PAYMENTS_NOT_CONNECTED }` and the UI states it. It does
**not** grant credits, and there is no development shortcut that does.
BP §26 — "don't ship a fallback that masks a real failure" — is the whole
argument: a top-up button that adds $25 to a balance while charging nobody is a
feature that reports success for work it never did, and it would be found in
production by a reconciliation rather than by a test.

`grantFromPayment` is real, complete and tested, and idempotent on the payment
id: a webhook retried four times grants once. It has no caller until billing
merges, which is stated in `§9` as the deferred child.

## 4. Access is a union, so an unexplained gate cannot be rendered

```ts
creditsViewSchema = z.discriminatedUnion('access', [
  z.object({ access: z.literal('entitled'),  balance: creditBalanceSchema,
             runsEstimate: z.string(), topUps: z.array(topUpOptionSchema),
             spendRule: z.string() }),
  z.object({ access: z.literal('not-subscribed'), reason: z.string().min(1),
             plans: z.array(planPriceSchema).min(1), appleNote: z.string().min(1),
             action: z.string().min(1) }),
])
```

The `not-subscribed` arm has **no balance field, no top-up field and no
`disabled` flag**. There is no value of this type that renders a dead control,
and none that renders a gate with no sentence — `reason` is `.min(1)`. This is
the same discipline that gives `MeterStyle` no red case and `LedgerModel` no
progress figure: the rule is enforced by the type, not by a reviewer noticing.

`plans` carries both prices always, on both surfaces, because APPS-00 requires
the App Store's higher price to be disclosed on the web rather than hidden from
web buyers.

## 5. Routing: which money pays, decided per provider, before anything spends

**"Credits are spent only when no key of the user's covers the run"** is read
literally, per provider — **and with the second half of the sentence**, which is
that credits only exist where we front the spend:

| Where the run executes | The user's standing on provider *p* | Who pays for *p* |
|---|---|---|
| anywhere | key held (`held-locally` or `held-in-cloud`) | **the key**, under its own budget, unchanged |
| **cloud** | no key, entitled | **credits** |
| **cloud** | no key, not entitled | **nobody** — refused, naming both ways out |
| **local** | no key | **the key**. See below. |

### 5.1 The correction the tests forced, and why it was a real defect

The first implementation routed on the key record alone: no key → credits. Every
suite that exercises a run on a Mac went red, and the reason was not a test
problem.

**`keyState` is what this service has been *told*, not what exists.** A free
user's Mac holds their keys locally and may never report them — nothing requires
it to, and the free tier is explicitly a Mac talking to a phone with no server
involved. Routing on the record alone would have refused every one of those runs
for lack of a balance the user was never eligible for, and no money of ours is
in that run at all. It is precisely the case APPS-00 names when it says a free
user "has nothing for credits to pay for".

So `execution` — `local` or `cloud` — is a field on `preflightRequestSchema`
rather than something inferred, because inferring it is what produced the bug.
It **defaults to `local`**: a caller that does not say is assumed to be spending
its own keys, which is the safe direction in the only way that matters, since it
can never silently spend ours. `RunsService` supplies it from the dispatch
target, where the fact actually lives.

The gate refusal is therefore reachable and real: a **cloud** run naming a
provider with no key, on an account with no subscription, can be funded by
nobody — there is no key for us to use and no entitlement to spend against.

The consequence, which answers the brief's second open question: **credits and a
user's own keys mix freely within one panel run.** A panel over Gemini (keyed)
and Perplexity (unkeyed) charges the Gemini budget and the credit balance in the
same run, and the ledger row's `charges[]` already carries the per-provider split
that makes that legible. No new mechanism was needed for it; it falls out of
routing per provider rather than per run.

**A breached budget is never quietly paid by credits.** A key exists, so the key
pays, so the budget refuses — and the refusal is the one `decideSpend` already
produces. Paying around a ceiling the user set with money they also paid for is
two user decisions overridden at once, and it would make the budget refusal a
suggestion.

`decideFunding` is a new pure function in `packages/contract/src/credits.ts`. It
**composes with `decideSpend` rather than replacing it**: it partitions the
requested providers into key-funded and credit-funded, hands the key-funded set
to `decideSpend` untouched (so every budget fixture and every refusal sentence
stays exactly as merged), and checks the credit-funded set against the single
balance in aggregate. Two refusal sources, one shape.

Aggregate, not per provider, because there is **one** balance. Three unkeyed
providers at `$7` each need `$21`, and checking each against the same `$10`
would pass all three.

## 6. The money rule, inherited rather than restated

Credits commit at the **high end of the estimate band** before the paid call and
settle to actuals afterwards — the identical rule `decideSpend` uses, for the
identical reason: reserving the low end and then overspending is the failure the
whole budget feature exists to prevent.

That is also what makes the brief's third criterion true. A run whose credits
would run out **cannot** run out part-way, because the high end was already
reserved. What can still happen is that actuals exceed the band, and that is a
settle rather than a refusal: `settle` never refunds and never charges past the
commitment, so the ledger and the balance agree.

The refusal, when the balance is short, carries the committed amount explicitly:

```
Not enough credits for this run
Estimated $3–7; $2.40 of your credit balance is available and $4.60 is already
committed to runs in flight. Nothing has been charged.
```

`committedCents` is a named field on the refusal, not a number folded into a
remainder, because "you have $2.40" and "you have $2.40 because $4.60 is
reserved by the run you started ninety seconds ago" are different facts and only
the second one is actionable.

## 7. One ledger, two kinds of row

The brief requires purchases in the **same ledger** as run costs, and
`packages/contract` owns that vocabulary. `ledgerEntrySchema` as merged is a
single object shape: `runId`, `label`, `amountCents`, `state`, `at`, `engine`,
`panel`, `charges`, with `amountCents === sum(charges)` and `centsSchema` at
`min(0)`.

A purchase does not fit it. There is no run, no engine, no provider charges, and
the money moves the other way.

**It becomes a discriminated union on `kind`.** The `run` arm is the merged
shape, field for field, plus `kind: 'run'`; the `credit-purchase` arm carries
`purchaseId`, `label`, `amountCents`, `state`, `at` and nothing else. Each
violation is then unrepresentable: a purchase cannot carry an engine, and a run
cannot omit one.

Four consequences, each one tested:

1. **The period total counts spend only.** The mock's period bar reads `$58.60
   across 11 runs` — its own words are a *run* count. A purchase in that total
   would make the number mean neither spend nor turnover. `summarise` filters to
   run rows; purchases appear in the list and not in the header.
2. **A purchase amount renders `+$25.00`.** The leading `+` is the only marker
   of direction, and it is enough because the row's words already say what it is.
   `centsSchema` stays `min(0)` — direction lives in the discriminant, never in
   the sign of a cents value.
3. **A purchase is never `faint`.** `ledgerAmountStyle` returns `faint` for a
   zero; a purchase of zero cannot exist (`min(1)`), so the case does not arise
   and is asserted rather than assumed.
4. **A purchase is labelled, like everything else.** `Credit top-up` /
   `$25.00 added — credits pay for a run when no key of yours covers it.`
   Generated with no model call, so DOS-ledger's rule that a charge cannot be
   unlabelled holds for the new arm without a new mechanism.

The meta line follows the same grammar as a run's: `9 Aug 10:31 · credit
top-up`, and `committed` appends while a payment is unconfirmed.

## 8. Refundability and expiry — the brief's first open question, answered

**Credits do not expire.** An expiry is a liability schedule, a warning
programme and a reconciliation story, and it would be the second thing in this
product that silently takes money away from a user (the first is a committed
estimate that is not refunded on failure, which at least corresponds to work
actually done). Not expiring costs nothing and needs no code.

**Credits are not refundable in-product.** They are spent on our provider
accounts, so a refund after spend is a loss we cannot recover, and a refund
before spend is a support judgement about a specific account. The wire declares
a `refunded` ledger state with **no producer in this item**, so adding it later
is not a breaking contract change — the same move `keyStorageState` used for
`held-in-cloud`. `DOS-admin` is where the producer belongs.

Both answers are surfaced, not buried: the entitled panel states them under the
top-up buttons in one line.

## 9. Scope, and what is deferred with its reason

**In:** `packages/contract` (credits vocabulary + the ledger union),
`packages/dossier-kit` (the Swift mirror, fixture-pinned), `apps/api` (the
credits module and the funding routing inside commit), `apps/web` (the Credits
panel on `/budgets`, plus the mock it is built against), `apps/macos` (the
Credits section, replacing the shell's empty state).

### 9.1 What was measured, and what was not

- **Measured.** Every gate forced uncached: turbo 23/23 with nothing cached,
  Swift `dossier-kit` 201 and macOS 351 by grepping `Executed [0-9]+ tests`
  rather than reading the tail, iOS 6, and a contrast sweep of both edited mocks
  in light and dark whose probe carries an injected negative control.
- **Not measured.** `pnpm mcp:gate` does not run in this worktree — `packages/mcp`
  is npm-based with its own `node_modules`, which a fresh worktree does not
  have, and installing into an off-limits package to run its gate is more risk
  than the evidence is worth. Isolation is proved instead by a **zero-line
  diff** across `packages/mcp`, tracked and untracked.
- **Not verified.** No screen here has been rendered in a running app. The web
  panel is asserted against rendered markup and the Mac's against its model; a
  browser and a Mac window are `design-review`'s and a human's.

**Deferred, each to a named owner:**

1. **iOS.** `apps/ios` holds a widget bundle, a Live Activity and an app shell —
   there is no tab bar, no navigation and no Spend tab to add a panel to.
   Building one is `DOS-ios-shell`'s job, and `DOS-ledger` deferred iOS for this
   exact reason. The `DossierKit` types the iOS screen will need are built here
   and tested here, so the deferral is a screen, not a model.
2. **The payment producer.** §3.2. `DOS-auth-billing` owns Stripe and StoreKit;
   `grantFromPayment` is the seam and is complete.
3. **Refund production.** §8. `DOS-admin`.
4. **iPadOS and widgets.** Neither mock carries credits, and inventing a surface
   the design contract does not carry exceeds the brief.

## 10. Acceptance

| # | Criterion | Where it is proved |
|---|---|---|
| 1 | A non-subscriber sees why credits are unavailable, not just a disabled control | `credits.test.ts` — the `not-subscribed` arm has no top-up field and `reason` is required; macOS `CreditsModelTests`; web `credits-panel.test.tsx` |
| 2 | Credits are spent only when no key of the user's covers the run | `credits.test.ts` `decideFunding` — keyed → `key`, unkeyed → `credits`, mixed panel splits |
| 3 | A breached budget is not paid around by credits | `credits.test.ts` — a keyed, breached provider refuses with the budget's own refusal even with a full balance |
| 4 | A run whose balance is short fails safe with the committed amount stated | `credits.test.ts` + `credits.service.spec.ts` — refusal carries `committedCents`, `charged: false`, and nothing is written |
| 5 | Credit purchases appear in the same ledger as run costs | `ledger.test.ts` union arms; `ledger.service.spec.ts` paging over mixed rows; `LedgerTests.swift` over the shared fixtures |
| 6 | The period total counts spend, not purchases | `ledger.service.spec.ts` — a purchase in the window does not move `totalCents` or `runCount` |
| 7 | A purchase grants exactly once however many times its webhook fires | `credits.service.spec.ts` — four `grantFromPayment` calls on one payment id, one grant |
| 8 | One account's credits read identically on Mac and web | `credits.fixtures.json`, read by `packages/contract` and `packages/dossier-kit` suites |
| 9 | A run on the user's own Mac never draws credits | `credits.test.ts` `fundingFor`; `credits.service.spec.ts` "never draws credits for a run on the user's own machine" |
| 10 | The panel spends exactly one filled proof-red, and the gated panel none | `topUpOptionsSchema` refuses any other list; `credits-panel.test.tsx` and `CreditsViewTests`, each with a negative control |
