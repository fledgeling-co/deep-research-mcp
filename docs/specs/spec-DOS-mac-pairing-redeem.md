# spec-DOS-mac-pairing-redeem — the Mac redeems its own code

**Id:** DOS-mac-pairing-redeem (pre-allocated by `ORCHESTRATOR.md`; not taken from the ledger)
**Surface:** macos + design · **Priority:** P0 · **Status:** Ready for Work
**Created:** 2026-08-12 · **Last updated:** 2026-08-12
**Brief:** `docs/features-to-triage/DOS-mac-pairing-redeem.md`
**Deferred by:** `spec-DOS-macos-credential.md` §8, first row
**Vocabulary owner:** `spec-DOS-pairing.md` §3.7 · **Design authority:** `design/DESIGN.md`;
behaviour `design/mocks/html/dossier-pairing-mock.html` §3 (five frames, committed `cf36334`)
**Integration branch:** `ai/monorepo-and-design-contract`

---

## 1. The gap

`DOS-macos-credential` shipped a credential store on the Mac — built, tested, merged —
and nothing can put a credential in it. `DeviceCredential.adopt(_:)` exists, writes to
the Keychain and clears the rejection latch, and **has no caller outside its own suite**.

The cause is in `apps/api`, and it is not a defect:

- `POST /v1/pairing/codes` (`OptionalDeviceCredentialGuard`) lets a device with no
  credential issue a code, and that call **creates the fleet** — `pairing.service.ts`
  mints `flt_…` when the caller has none. It returns no credential.
- `POST /v1/pairing/redeem` is the **only** route that mints a credential, and it
  mints it to the **redeeming** device.

So a Mac that only issues has created a fleet it cannot authenticate to. Three shipped
features — progress reporting, agent mode, and the vault deposit — are switched off
behind that one hole.

**The owner decided this on 12 August 2026: the first Mac issues a code and then
redeems it itself.** No API change. `redeem` stays the only route a credential is ever
minted on. The rejected alternative — `codes` returning a credential to its
unauthenticated caller — bought one saved step for a weaker posture. **A diff that
changes either endpoint's contract is a signal this decision was re-litigated in code.**

## 2. Decisions

### D1 — Self-pairing only; joining an existing fleet is a separate feature

This item delivers **one** flow: a Mac with no credential creates its own fleet and
authenticates to it. A *second* Mac joining an *existing* fleet — someone reads a code
aloud from Mac 1 and types it into Mac 2 — uses the identical `redeem` call and differs
only in where the code came from, but it needs a code-entry surface the mock does not
draw, and the brief is explicit that the mock's second frame is *"the Mac's own
redemption, not the phone's"*. Deferred child 1.

### D2 — The shell records the intent; the host performs it

`ShellStore`'s rule is that controls record intents and never execute, which is what
makes a wedged or force-quit window unable to damage work in flight. Pairing is two
HTTP requests, so it takes the shape `depositKey` and `attachFleet` already have: a new
`Intent.Kind`, written by the button, consumed by `IntentRouter` — the only consumer of
the intent directory. `apps/macos` gains no `URLSession` in the shell target.

`IntentRouter`'s switch is total, so the new kind stops it compiling rather than being
dropped in silence. This is the first kind that routes to real work rather than to
`ownedElsewhere`, which is the point: the feature exists so those three seams stop
being dormant.

### D3 — A transport protocol, shaped exactly like `ProgressTransport`

`ProgressTransport` is the precedent and it is a good one: a protocol whose method is
non-throwing and `Void`-returning **by signature**, so "pairing never blocks or fails a
tick" is a property of the type rather than a promise in a comment; a
`RecordingProgressTransport` the suite drives; and a real `URLSession` implementation
that resumes a task and returns, so a wedged upstream costs a socket and never a tick.

`PairingTransport` copies that shape for `issue` and `redeem`. The endpoint is resolved
through `ProgressEndpoint.resolve`, which is already the repo's answer to `URL(string:)`
happily producing `javascript:` and `file:` URLs from a settings field a person types
into. A bad endpoint yields **no request at all**.

### D4 — While credential bytes are present, this Mac will not pair again

The brief asks what re-pairing does to the old fleet. The answer is that it must not be
reachable, because `codes` with no credential **mints a new fleet**: a second self-pair
would silently create a second fleet and walk away from the first — with its reports,
its budgets, and every phone paired to it still pointing at a Mac that no longer
answers to it. Nothing client-side can undo that; there is no delete-fleet route.

So the pair action is refused whenever the store holds credential bytes, and the control
stays **visible and disabled with its reason stated** — DESIGN.md §7's rule for an
unavailable action, and the mock's fifth frame.

**The guard reads the store, not `DeviceCredentialState`.** That distinction is
load-bearing. `rejected` is a latch in memory that clears on relaunch, and a revoked
credential is byte-identical to a live one — `spec-DOS-macos-credential` D4 states that
staleness is **not locally detectable**. If `rejected` were allowed to re-pair, one
transient 401 through a bad minute would orphan a fleet, which is precisely the harm D5
of that spec refuses to make destructive. The cost of being strict is that a person
must unpair first; the cost of being lax is unrecoverable and invisible.

### D5 — Pairing is single-flight, and the guard alone does not deliver that

The stored-bytes guard in D4 is **empty at the moment two attempts start**. Two presses
in the same tick, or a double-click, would both read "no credential", both call `codes`,
and create **two** fleets — the second credential overwriting the first, leaving one
orphan. The guard prevents a second pairing *later*; it does nothing about a second
pairing *now*.

So the coordinator is single-flight: a pairing already in flight refuses a second
request rather than starting one. This is the Sentinel finding that the original
analysis missed, and it is an acceptance criterion rather than an implementation note.

### D6 — The credential is written before the intent is consumed

`IntentRouter` consumes an intent after acting, so a crash in the gap replays it. Three
windows, and only one of them costs anything:

| Crash after | Server state | Client state | Cost |
|---|---|---|---|
| `codes` returns | a fleet with no device | nothing stored | An empty fleet nobody can reach and nothing is in. Harmless; the code expires in five minutes. |
| `redeem` returns, before the write | a fleet with this device | nothing stored | **The only real loss** — a credential minted and dropped. The replay creates a second fleet. |
| the write | a fleet with this device | credential stored | The replay hits the D4 guard and refuses. Correct. |

The write is therefore the commit point and happens before consumption. The middle
window is one Keychain call wide and cannot be closed from this side — the server has
no "did I already mint one for this device" route, and inventing one would be the API
change this item is forbidden to make. It is recorded rather than hidden.

### D7 — The credential never reaches an outcome, a diagnostic, or a screen

`IntentRouter.Outcome` is `Equatable` and its cases surface in `RunHost.TickReport`,
which is a diagnostic surface. A case carrying the credential would put it there by
construction. So the success outcome carries the **fleet id** at most — which the paired
frame renders, because it names *which* fleet a person joined — and there is no case,
parameter or payload key in this feature that a credential could occupy.

That mirrors the rule `IntentPayload` already enforces for provider keys: *"there is no
key beside this one for the key material, and that absence is the design"*. The absence
is the enforcement, and it is asserted exhaustively rather than remembered.

### D8 — The installation id lives in settings, not the Keychain

`redeem` takes an `installationId`: client-generated, stable per install, 8–128
characters, and documented by `apps/api` as *"trusted for UX and NOT for security"* —
it is what the mock's "then this device waits 15 minutes" counts against, and the
service also counts per IP precisely because a client can rotate it.

It is therefore **not a secret** and goes in `ShellSettings` beside the other shell
preferences, minted once. Putting it in the credential Keychain service would put a
non-secret in a store whose whole job is secrets and which unpair clears — and losing
it on unpair would silently reset this Mac's attempt budget. It is generated from
`SystemRandomNumberGenerator` anyway: it costs nothing, and a colliding or guessable
value would let one machine consume another's attempt allowance.

## 3. Scope

**In:** a pairing transport and its recording fake; a pairing coordinator carrying the
guard, the single-flight latch and the two-step flow; one new `Intent.Kind` and its
`IntentRouter` route; the Fleet pairing surface in `DossierUI` with the five states the
mock draws; `ShellSettings.installationId`; `ShellStore` publishing the pairing state on
the tick it already publishes `credentialState` on; and their suites.

**Out, and why:**

- **Joining an existing fleet from a second Mac.** D1. Deferred child 1.
- **An unpair control.** `DeviceCredential.clear()` is built and tested;
  `spec-DOS-macos-credential` §8 already owns the control as a deferred child of
  `DOS-pairing`'s Fleet row. **This item makes that child materially more urgent** — see
  §6, finding 1.
- **`POST /v1/pairing/codes` and `POST /v1/pairing/redeem`.** Unchanged, asserted at 0
  diff lines. Changing either is the re-litigation signal.
- **Bonjour / the LAN transport.** `spec-DOS-pairing` §4 defers the socket layer;
  `LanPairingHost` is the decision half and this item uses the cloud transport.
- **`packages/mcp`** — off limits to this fleet, asserted at 0 diff lines.
- **`docs/features-to-triage/LEDGER.md`, `ORCHESTRATOR.md`, `orchestrator-hierarchy.html`**
  — the orchestrator is their sole writer. Siblings are live on them.
- **`design/DESIGN.md` and every mock but `dossier-pairing-mock.html`** — a sibling
  runner owns `dossier-macos-mock.html` this wave.

## 4. Acceptance criteria

| # | Criterion | Proved by |
|---|---|---|
| A1 | With no credential, the Fleet surface offers one pair action; taking it issues a code and redeems it, and the returned credential is written through the existing store | coordinator tests over the recording transport |
| A2 | The credential lands via `DeviceCredential.adopt`; no second store, and `kSecClassGenericPassword` still appears in exactly the two existing backends | coordinator tests + a source scan |
| A3 | **A Mac holding credential bytes does not pair again** — refused, control visible and disabled with its reason, stored bytes untouched | guard tests over `.present` **and** `.rejected` |
| A4 | The guard reads stored bytes, not the state enum: a **rejected** credential still refuses to re-pair | a test that latches a rejection and asserts the refusal |
| A5 | **Two concurrent pair requests produce one fleet** — the second is refused while the first is in flight | a stalling transport, two requests, one `codes` call asserted |
| A6 | Every redeem refusal reason — malformed, locked-out, unknown, expired, spent — and every transport failure yields a distinct sentence a person can act on; none is silently dropped | one case per reason, exhaustively over the enum |
| A7 | **The credential never reaches a log, a diagnostic, an outcome, an intent payload, argv, `status.json`, or any rendered surface** — asserted over every failure path, with a negative control proving the assertion can fail | a sweep test carrying a known sentinel credential |
| A8 | The shell opens no socket: the action writes an intent and the host performs it; the shell target gains no `URLSession` | a source scan over the shell target |
| A9 | A malformed endpoint yields no request at all | coordinator test with a `javascript:` endpoint |
| A10 | The pairing surface renders the five drawn states and the pairing succeeds end to end with no percentage, bar, or credential on screen | view-model tests |
| A11 | `POST /v1/pairing/codes` and `POST /v1/pairing/redeem` are unchanged | `git diff --numstat` = 0 over the pairing route and its contract schemas |

## 5. Assumptions carried

1. **The credential is an opaque UTF-8 string** and nothing on this side parses it
   (`spec-DOS-macos-credential` §5.1).
2. **One fleet per device**, so one stored credential with no fleet id beside it. The
   fleet id is displayed from the redeem response, not stored as a second authority.
3. **The device name is the machine name**, truncated to the 60 characters the contract
   allows. A Mac that has never been named sends `This Mac`.
4. **The device kind is `mac`.** The contract's four kinds are fixed and this surface is
   only ever a Mac.
5. **A failed pairing stores nothing**, so pressing the action again starts cleanly
   rather than resuming half a pairing. The mock says this in the refusal frame.

## 6. What the review found that the brief did not

1. **This feature creates a state with no exit.** After pairing, the only route back is
   unpair, and **no unpair control exists on the Mac** — it is a deferred child of
   `spec-DOS-macos-credential` §8 with `clear()` already built and tested. That was
   acceptable while nothing could pair; it is not once pairing ships. The guard in D4 is
   still correct — the alternative silently orphans a fleet — but the pair is
   incomplete. **Recommended as the immediate next child, and it is small.**
2. **Concurrency, not just recurrence.** D5. The stored-bytes guard is empty at the
   moment two attempts begin, so it does not prevent a double-press creating two fleets.
3. **The diagnostic surface is a leak path.** D7. `IntentRouter.Outcome` reaches
   `TickReport`, so a credential-carrying case would land in a diagnostic by
   construction rather than by mistake.

## 7. Deferred children discovered

Recorded for the orchestrator to allocate serially; this item does not take the ledger.

| Child | Why | Suggested deps |
|---|---|---|
| **An unpair control on the Mac** | §6.1 — this item creates a state the UI cannot leave. `clear()` is built and tested; only the control is missing. | This item. **P1, and small.** |
| **A second Mac joins an existing fleet** | D1 — same `redeem` call, plus a code-entry surface the mock does not draw. | This item; needs a mock frame first. |
| **Re-pair after a genuine revocation** | D4 refuses every re-pair while bytes are present, which is right for a transient 401 and heavy-handed for a credential the owner really did revoke. Distinguishing them needs something `apps/api` does not currently offer. | The unpair control; likely an API brief in that ledger. |
| **Bonjour advertise/browse** | Unchanged from `spec-DOS-pairing` §7 — `LanPairingHost` is the decision half. | None. |

---

## Triage — 2026-08-12

**Ready for Implementation Plan**

**Sentinel review:** S2 — Approve with assumptions. Governance-adjacent: this feature
creates the whole of a machine's authority over a fleet, and its worst failure is
silent and effectively permanent. No regulated-disclosure surface, so no legal overlay.
Reviewed on the strong model end to end, as S2 requires.

**Cross-family spec review:** `codex: opted out (ORCHESTRATOR.md "Fleet policy") → claude`.
This fleet runs Anthropic-only because every such call would transmit an unreleased
product to a third party. The in-family review ran instead; it is weaker evidence than
an out-of-family one and that is recorded rather than hidden. This is the repo's
declared correct outcome, not a degradation.

**UI & logic preview** *(rough sanity check — is this the surface area you expected?)*

- **Where it shows up:** the Mac's own Fleet section *(customer-facing — an existing
  surface that gains its first unpaired state)*. Nothing on the phone, the web app or
  the admin console changes, and no new screen is added.
- **What users will see — per surface:**
  - Mac, Fleet section: an unpaired state with one primary action; a working state
    while it pairs; the machine's own row once it succeeds, with the fleet's name in
    small type; a refusal panel stating what went wrong and offering another attempt;
    and, on a Mac that is already paired, the same action greyed out with the reason
    written beside it.
- **Behaviour changes:**
  - A Mac can join a fleet for the first time, which switches on three things that have
    been dormant since they shipped: run progress reaching your phone, agent mode, and
    depositing a key for cloud runs.
  - A Mac that is already paired will not pair a second time, because doing so would
    quietly start a fresh fleet and abandon the one holding your reports, your budgets
    and every phone you paired.
  - Nothing is stored unless the whole thing succeeds, so a failed attempt leaves no
    half-finished state.
- **Design reference:** `design/mocks/html/dossier-pairing-mock.html` §3 is canonical
  for all five states and their copy.

**Assumptions**

- `[Experience]` Only a Mac starting its **own** fleet is covered (rather than also
  typing in a code from another Mac). *(brief specifies one new frame, and it is this one)*
- `[Experience]` The empty state is Actionable — it carries the single action. *(matches the web fleet page)*
- `[Experience]` A failed attempt stores nothing and restarts cleanly. *(safer than resuming a partial pairing)*
- `[Data & scope]` An already-paired Mac is refused rather than warned-and-allowed. *(the alternative loses a fleet irreversibly)*
- `[Data & scope]` A Mac whose credential was rejected is also refused. *(a rejection can be a bad minute; treating it as permission would orphan a fleet)*
- `[Data & scope]` The machine sends its display name, shortened if very long. *(the name is already how every client refers to it)*
- `[Operations]` Two rapid presses produce one fleet, not two. *(a double-click must not cost a fleet)*
- `[Operations]` A badly-typed server address produces no attempt at all. *(existing rule for this field)*
- `[Compliance]` The credential is never shown, logged or written to a diagnostic; the fleet's name is shown because a person may need to read it aloud. *(a proof you can read off a screen is one somebody can photograph)*

*If any of these are wrong, edit it inline (or correct an assumption) in this file and
re-run `/triage DOS-mac-pairing-redeem` before the planner picks this up.*

**Ledger row this item would have written, had the ledger not been the orchestrator's:**

`| DOS-mac-pairing-redeem | The Mac redeems its own code | 2026-08-12 | Ready for Plan |`

## Plan — 2026-08-12

Implementation plan: `docs/plans/plan-DOS-mac-pairing-redeem.md` (Plan size: Standard,
lower end — seven slices, Swift only).

No scope narrowing: every triage assumption maps to a slice, checked mechanically in the
plan's §3. Every existing path the plan names was verified present and every
to-be-created path verified absent before the status moved.

---

## Progress — delivered

Seven slices on `feature/DOS-mac-pairing-redeem`, each committed as it went green.

| Slice | What |
|---|---|
| Installation id | Minted once from the CSPRNG into ordinary settings, not the credential Keychain — which unpair clears. |
| Transport | `PairingTransport` after `ProgressTransport`'s shape, its recording fake, and the real `URLSession` one. |
| Coordinator | Every guard, with the store read and the in-flight claim under **one** lock. |
| Intent | `Intent.Kind.pairThisMac` and the first route that does real work rather than naming an owner. |
| Panel | The five drawn states resolved in `AppCore`, rendered by `DossierUI`. |
| Button | `ShellStore` publishes the panel on the tick it already runs; the host is wired with a live coordinator. |
| Sweep | Eight failure paths against a sentinel, with two negative controls. |

### The five criteria the review added to the brief

| # | Proof |
|---|---|
| A3/A4 | `PairingCoordinatorTests` — refused for `.present` **and** `.rejected`; `hasStoredCredential` is asserted to disagree with `current` on a rejected credential, which is the whole distinction. |
| A5 | Two sequential starts under a stalling transport, **and** 32 threads through `concurrentPerform`. Mutation-verified: splitting the atomic claim made it report 4 claims and 4 `codes` calls — three fleets created and abandoned — then it was restored. |
| A6 | One sentence per reason, switched without a `default`; the set is asserted to have no duplicates. |
| A7 | `PairingCredentialLeakTests` over eight paths, each with a negative control that requires the probe to fire. |
| A8 | A source scan matching `URLSession` **usage**, whose own control requires the same probe to find the two real transports. |

### Verification record

Every gate run in this worktree at `feature/DOS-mac-pairing-redeem`.

| Gate | Command | Result |
|---|---|---|
| JS workspace | `pnpm exec turbo run lint typecheck build test --force` | `Tasks: 24 successful, 24 total` · **`Cached:  0 cached, 24 total`** · exit 0 |
| dossier-kit + typefaces | `pnpm swift:gate` | `Executed 290 tests, with 0 failures` |
| macOS | `pnpm swift:gate` | `Executed 947 tests, with 0 failures` · `** BUILD SUCCEEDED **` |
| iOS | `pnpm swift:gate` | `Executed 75 tests, with 0 failures` (iPhone) · `Executed 75 tests, with 0 failures` (iPad) · `** TEST SUCCEEDED **` |
| Swift gate overall | `pnpm swift:gate` | exit 0 |
| `apps/api` + `packages/contract` isolation (A11) | `git diff --numstat <base>...HEAD -- apps/api packages/contract \| wc -l` | **`0`** |
| `packages/mcp` isolation | `git diff --numstat <base>...HEAD -- packages/mcp \| wc -l` | **`0`** |
| No TypeScript at all | `git diff --numstat <base>...HEAD -- '*.ts' '*.tsx' '*.mjs' '*.json' \| wc -l` | **`0`** |
| Mock, light | `node scripts/contrast-sweep.mjs … light` | 285 nodes, **0 real failures**, both controls CAUGHT, theme read back as `light` |
| Mock, dark | `node scripts/contrast-sweep.mjs … dark` | 285 nodes, **2**, both the `dossier.` full stop at 3.80 that DESIGN.md §2 exempts as a logotype. The unmodified file measures the same 2 over 224 nodes, so the 61 new text nodes introduce none. |

macOS went 869 → 947 (+78). `swift test` printed `Test run with 0 tests in 0 suites passed`
three times beside those counts — the documented green zero, recorded so a reader knows
it was seen and not mistaken for the result.

**A note on a gate that lied and then did not.** The first forced JS run reported
19/24 with `web#test` failing: two `env-completeness` tests that sweep the whole repo
timed out at their 5-second limit while `pnpm swift:gate` was saturating the same disk.
Re-run with nothing competing, `apps/web` is `371 passed`, exit 0, and the full forced
gate is 24/24 with `0 cached`. The lesson is narrow and worth keeping: **do not run the
Swift and JS gates concurrently in one worktree** — a filesystem-sweeping test with a
short timeout reads disk contention as a failure.

`external-model-clis: off` — **codex: opted out (ORCHESTRATOR.md "Fleet policy") → claude.**
Every review pass here was in-family, which the repo's marker makes the correct outcome
rather than a degradation.

### One unrelated fragility observed while gating, not fixed here

`apps/web/lib/env-completeness.test.ts` has a 5-second timeout on a test that walks the
repository. It is sound on an idle machine and fails on a busy one; it is not this
item's surface, and its owner should consider whether the budget should scale with the
tree rather than being a constant.
