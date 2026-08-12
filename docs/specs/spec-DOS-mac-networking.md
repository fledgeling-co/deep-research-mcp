# spec-DOS-mac-networking — the Mac performs what it records

**Id:** DOS-mac-networking (pre-allocated by `ORCHESTRATOR.md`; not taken from the ledger)
**Surface:** macos + design · **Priority:** P0 · **Status:** In Review (delivered, unmerged)
**Created:** 2026-08-12 · **Last updated:** 2026-08-12
**Brief:** `docs/features-to-triage/DOS-mac-networking.md`
**Depends on:** `DOS-mac-pairing-redeem` — **merged at `4036b15`**
**Deferred by:** `spec-DOS-macos-settings-wires.md` §8 (rows 1, 4) · `spec-DOS-macos-credential.md` §8 (row 3)
· `spec-DOS-macos-progress.md` §12.1 · `spec-DOS-key-vault.md` "Deferred, and why" (row 1)
**Design authority:** `design/DESIGN.md`; behaviour `design/mocks/html/dossier-macos-mock.html` §`#vault`
**Integration branch:** `ai/monorepo-and-design-contract`

---

## 1. The gap, restated against the tree

The brief says four features each deferred to "the Mac's networking path" and asks for
**one** path rather than four. That is the right ask. But three of its four numbered
items were closed by work that landed after it was written, and building them would
have produced a second renderer, a second reporter, and an impossible request.

**Checked, and already closed — no work here:**

| Brief claim | What the tree says |
|---|---|
| 3. `POST /v1/runs/:id/progress` → the reporter is "written and dormant" | **Live.** `RunHost.init` and `HostAssembly` both default `progress: RunProgressReporter? = RunProgressReporter.cloud()`, and `.cloud()` binds `DeviceCredential.shared`, read **at send time** (`RunProgressReporter` reads `credential.current` inside `report`, not at construction). The moment `DOS-mac-pairing-redeem` put bytes in the store, progress began reporting. Nothing to write. |
| 2. "**The macOS mock draws no deposit surface** — that frame is part of this item" | **Drawn, and built against.** `dossier-macos-mock.html` §`#vault` carries four frames (disclosure sheet, the row board, the revoke sheet, the unconfigured refusal), and `VaultRow.swift` / `VaultDepositSheet` / `VaultRevokeSheet` already render all of them. `VaultRow`'s own doc comment says so: *"The mock carries one now (`#vault`), and this is the build against it."* |
| 1. `attachFleet` → the fleet-account-link endpoint | **Not performable by this Mac, at any endpoint.** `spec-DOS-fleet-account-link` §8: *"The Mac cannot link — it holds a device credential and has no account session, and inventing one would contradict 'an account is an upgrade, not a precondition'."* Confirmed at the wire: `fleetSchema` (`packages/contract/src/device.ts:101`) carries `fleetId`, `devices`, `cloud`, `now` — **no link field** — so no device-authenticated route reports or sets it either. §5 below. |

**What is actually missing is one thing, and the brief's item 4 names it.** The vault is
the only one of the four whose routes take a **device credential**, which this Mac now
holds. `VaultController` is `@UseGuards(DeviceCredentialGuard)` on all three routes and
is *fleet-scoped by the credential rather than by anything the caller says*. So:

- `IntentRouter` consumes `.depositKey` and `.revokeKey` and returns `ownedElsewhere` —
  a person presses **Deposit this key**, the sheet closes, and nothing happens, for ever.
- `StatusSnapshot.vault` is read and fully rendered by `VaultRow` and is written by
  nobody: `StatusProjection.compose` has no `vault:` parameter, so it stays `.unreported`
  on every tick. The board a person reads is permanently "This Mac has not been told".

That is one authenticated path — a client, a coordinator, a route, a projection — and
building it is this item.

## 2. Decisions

### D1 — One client, one place the credential is attached

The brief's "one networking path, not four" is the requirement, and the enforceable form
of it is: **exactly one type in `apps/macos` sets an `Authorization` header for the
vault**, and its tests assert that the header is set nowhere else. `CloudProgressTransport`
already states the rule for its own route — *"Applied in exactly one place… a request
built without it is not an unauthorised request, it is a request against somebody else's
idea of who is asking"* — and this is the second and last instance of it.

`VaultTransport` copies `ProgressTransport`'s shape exactly, because that shape is
already load-bearing here: non-throwing and `Void`-returning **by signature**, so "a
vault call never blocks or fails a tick" is a property of the type rather than a promise
in a comment. Three fakes-and-reals in the same file, as `ProgressTransport.swift` has.

The endpoint resolves through `ProgressEndpoint.resolve`, unchanged and un-copied — a
`javascript:` or `file:` endpoint typed into the settings field yields **no request at
all**, and that check now guards two routes from one implementation.

### D2 — The plaintext is read at send time, from the Keychain, and never travels

`VaultDepositTests` already pins the property this rests on: an intent's payload
vocabulary is `provider` + `acknowledgedDisclosure` and nothing that could hold a
secret, asserted over the complete vocabulary and re-read off disk. The key does not
travel through the intent because *it does not travel at all* — it is in
`ProviderKeyStore`'s Keychain before the sheet opens, and the coordinator reads it there
at the moment it builds the request.

So the plaintext's whole lifetime is inside one function: read from Keychain → encode
into the body → the `URLRequest` is handed to `URLSession`. It is never stored on the
coordinator, never returned, never in an `Outcome`, and never in a `VaultStatus`.

### D3 — No outcome, notice or snapshot may carry either secret

`IntentRouter.Outcome` is `Equatable` and reaches `RunHost.TickReport`, a **diagnostic**
surface — `spec-DOS-mac-pairing-redeem` D7 established this and it binds here with one
more secret in play. This item's outcomes name a **provider id** (`"gemini"`) and at
most a refusal sentence, and there is no case, parameter or payload key one could
occupy.

The bar is higher than pairing's because there are now **two** secrets on this path: the
device credential *and* the provider plaintext. `PairingCredentialLeakTests.swift` is the
shape — a sweep over every failure path against a known sentinel, each with a negative
control that requires the probe to fire — and this item's copy carries **two** sentinels
through every path.

`StatusSnapshot.VaultStatus` needs no new guard: it already *structurally* cannot hold a
key (*"There is no field here a plaintext could occupy"*), and the wire schema it mirrors
says the same. The property is inherited; the test that it still holds is not.

### D4 — A failed call becomes an `Attention` row, because that surface now exists

The brief hedged — *"the `Attention` row `DOS-run-attention` builds is the home, **if it
lands first**"*. It landed, at `4f2c794`. `StatusSnapshot.Attention` and the
`notices:` parameter on `RunHost.publish` are both in the tree, and
`RunHost.tick` already funnels refusals, delivery errors and suppressions through
`notices.rows(...)`.

So a vault call that fails is a row, and the kind is **`.refusal`** — the enum's own
definition is *"Something the person asked for that did not happen"*, which is exactly a
deposit that was pressed and did not land. Not `.delivery`: that case is documented as
belonging to a progress report specifically, and widening it would make a suppressed
report and a failed deposit indistinguishable on a surface built to distinguish them.

This is what satisfies the brief's *"a call that fails leaves the intent legible rather
than silently dropped"*, and it costs no new surface.

### D5 — `attachFleet` is left exactly as it is, and that is the finding

The Mac cannot link a fleet to an account (§1, third row). It is not a missing endpoint
or an unbuilt host half — a device credential is the wrong *kind* of authority, and the
route that would take it does not exist because the product decided an account is an
upgrade rather than a precondition.

`SettingsView` currently offers the control (`AccountRow(state: account) { onIntent(.attachFleet, [:]) }`).
Two things are true of it: the state it renders is always `nil`, because nothing writes
`StatusSnapshot.account` either; and the intent it writes is consumed and dropped. So the
row is inert in both directions and shows nothing today.

**Changing it is `DOS-fleet-link-surface`'s** — a queued wave-3 sibling whose whole
subject is this row. Touching it here would take a decision out of the hands of the item
that owns it and put a second opinion about fleet linking in the tree. Recorded as
finding 1 and deferred child 1; **zero lines of this diff touch it**.

### D6 — The status read is a tick-rate GET, and its absence is not an error

`GET /v1/vault` is how `.vault` becomes populated. It runs on the same tick as everything
else, through the same transport, and its failure mode is the one the whole shell already
has: the last-known board stays, and `StatusSnapshot.freshness` makes staleness visible
within thirty seconds.

**`unreported` is never overwritten with a guess.** A Mac with no credential, no
endpoint, or no answer keeps `.unreported`, which `VaultRow` renders as *"This Mac has
not been told which keys are held for cloud runs."* — not `absent`, which would render
as **"Not deposited"** and invite somebody to re-deposit a key that is already held. That
is the same distinction `StatusSnapshot.account`'s comment draws for itself (*"nil is
'the host has not said', which is not the same as 'it refuses'"*), and the same one
`VAULT_ENTRY_STATES` draws between `revoked` and `absent`.

### D7 — Offline is the free tier, so the vault path is entirely best-effort

The Mac with no network runs research locally and always could. Nothing in this item may
change that: every vault call is fire-and-forget from the tick's point of view, no call
is awaited, and a dead network costs a socket and a dimmed board. The rate limiter is
the server's (`@Throttle 10/60s` on deposit and revoke) and is respected by the shape of
the interaction — these are humans pressing buttons — rather than by a client-side
limiter this path does not need.

## 3. Scope

**In:** `VaultTransport` + `RecordingVaultTransport` + `CloudVaultTransport`;
`VaultCoordinator`; `IntentRouter` routes for `.depositKey` and `.revokeKey` with their
outcomes; `vault:` threaded through `RunEngine.publish` → `StatusProjection.compose`;
the failure→`Attention` rows; the two mock frames in §4; and their suites.

**Out, and why:**

- **`attachFleet`, `StatusSnapshot.account`, and the Settings account row.** D5.
  `DOS-fleet-link-surface` owns it. Deferred child 1.
- **Progress reporting.** Already live (§1). No file it owns is touched.
- **`VaultService.release` and anything that reads key material back.** The API states it
  and it binds here: *"`release` is not here and must never be… Giving it a route would
  end the property that no read path on this API returns a provider key."* The Mac has no
  route to it and this item adds none.
- **`apps/api` and `packages/contract`** — asserted at 0 diff lines. Every route this
  item calls already exists and is already tested; a diff here is the signal that a
  client problem was solved on the server.
- **`packages/mcp`** — off limits to this fleet, asserted at 0 diff lines.
- **`ORCHESTRATOR.md`, `docs/features-to-triage/LEDGER.md`, `orchestrator-hierarchy.html`,
  `design/DESIGN.md`** — the orchestrator is their sole writer; siblings are live on them.
- **`dossier-pairing-mock.html`** — `DOS-mac-pairing-redeem`'s, merged. Untouched.
- **A client-side rate limiter.** D7.

**Files this item owns** (the wave-2 file split ORCHESTRATOR.md requires between macOS
siblings — `DOS-run-in-flight` is the other macOS runner this wave):

| Path | New? |
|---|---|
| `apps/macos/Sources/DossierRunLifecycle/Host/VaultTransport.swift` | new |
| `apps/macos/Sources/DossierRunLifecycle/Host/VaultCoordinator.swift` | new |
| `apps/macos/Sources/DossierRunLifecycle/Host/IntentRouter.swift` | edit — the two `unowned` rows and the `Outcome` enum |
| `apps/macos/Sources/DossierRunLifecycle/Host/RunHost.swift` | edit — the vault supplier and its notices |
| `apps/macos/Sources/DossierRunLifecycle/Host/HostAssembly.swift` | edit — construction |
| `apps/macos/Sources/DossierRunLifecycle/StatusProjection.swift` | edit — `vault:` on `compose` |
| `apps/macos/Sources/DossierRunLifecycle/RunEngine.swift` | edit — `vault:` on `publish` |
| `apps/macos/Tests/DossierRunLifecycleTests/Vault*.swift` | new |
| `design/mocks/html/dossier-macos-mock.html` | edit — §4, the two absent frames |

## 4. The design frame this item does owe

The brief's design instruction was aimed at a surface that already exists, but the
**networking states** are genuinely undrawn, and they are the ones this item creates.
`#vault` draws four frames in which every call has already resolved. It does not draw
either state a request in flight produces:

1. **In flight.** A person presses *Deposit this key*; the sheet closes; the PUT is in
   the air. Today the board is unchanged and the press appears to have done nothing —
   which is the state a networking path introduces and the mock has no answer for. The
   row shows a working state, no percentage and no bar (DESIGN.md forbids a fabricated
   one, and this request has no measurable progress).
2. **The call did not land.** The deposit was attempted and failed — offline, refused,
   or unreachable. The board keeps its **last known** state, dimmed rather than blanked
   (*"an unreachable machine is dimmed, never hidden"*), with the `Attention` row from D4
   carrying the sentence. Not an error-red board: nothing was destroyed, and the key is
   exactly where it was.

Both are added to `#vault` as one window group. Accent budget is untouched — the
deposit sheet's confirm stays this viewport's single filled proof-red, the in-flight and
failed states carry none, and revoking stays ghost.

## 5. Acceptance criteria

| # | Criterion | Proved by |
|---|---|---|
| A1 | A `depositKey` intent performs `PUT /v1/vault/:provider` carrying the plaintext from the Keychain and the acknowledged disclosure version; a `revokeKey` intent performs `DELETE /v1/vault/:provider` | coordinator tests over the recording transport |
| A2 | **The credential is attached in exactly one place** — a source scan finds `Authorization` set in `CloudVaultTransport` and `CloudProgressTransport` and nowhere else in `apps/macos`, with a control that requires the probe to find both | source scan + its negative control |
| A3 | **Neither secret ever reaches a log, a diagnostic, an `Outcome`, a `TickReport`, an intent payload, `status.json`, or a rendered surface** — over every failure path, with negative controls proving each probe can fail | a sweep carrying **two** sentinels, after `PairingCredentialLeakTests` |
| A4 | `StatusSnapshot.vault` is populated from `GET /v1/vault` and rendered by the board that already exists | projection tests + a `compose` test |
| A5 | **`unreported` is never overwritten with a guess** — no credential, no endpoint, or no answer leaves the board `.unreported`, never `absent` | one test per cause |
| A6 | A malformed endpoint yields **no request at all** | coordinator test with a `javascript:` endpoint |
| A7 | Every failure — offline, 401, 403, 404, 409-refused, 5xx, malformed — yields a distinct `Attention` row a person can act on, and none is silently dropped | one case per outcome, exhaustive over the enum |
| A8 | A 401 rejects the credential through the **one** existing handler (`DeviceCredential.reject`), not a second one | coordinator test asserting the shared latch |
| A9 | The tick never blocks: a stalling transport leaves `tick()` returning and runs advancing | a stalling transport, as `RecordingProgressTransport.stalls` does |
| A10 | The shell opens no socket — `apps/macos`' shell target gains no `URLSession`; the shell records, the host performs | source scan over the shell target |
| A11 | `apps/api`, `packages/contract` and `packages/mcp` are unchanged | `git diff --numstat` = 0 over each |
| A12 | The mock's two new frames render, carry no fabricated percentage, and add no second filled red to the viewport | contrast sweep, light + dark |

## 6. What the review found that the brief did not

1. **Three of the brief's four items were already closed** (§1), and one of them —
   `attachFleet` — is not merely done but **not possible** with the authority this Mac
   holds. Building it would have meant inventing an account session on the Mac, which
   `APPS-00` forbids. This is the fifth stale claim round 7 has found and the second that
   would have produced a duplicate implementation.
2. **The feature is smaller than its P0 suggests, and its P0 is still right.** What
   remains is one client and one projection — but it is the difference between a button
   that works and a button that has never once done anything, on the one surface where a
   person hands over a provider key.
3. **`ProgressEndpoint.resolve` is now guarding two routes**, which makes it repo
   infrastructure rather than the progress reporter's private helper. It is not moved —
   moving it would be a diff in a file this item otherwise does not touch — but its
   doc comment no longer describes its whole reach, and that is worth a follow-up.
4. **The deposit's disclosure is enforced end to end and nothing checks the round trip.**
   The Mac renders `VaultDisclosure.all` (pinned to `VAULT_DISCLOSURE`), sends
   `acknowledgedDisclosure: 1`, and the server refuses a stale value — three pinned
   halves with no test that crosses all three, because `apps/api` has no deployment.
   Stated, not fixed; the same gap `spec-DOS-key-vault` records as *"the wire between the
   web app and the API has never carried a byte"*.

## 7. Deferred children discovered

| Child | Why | Suggested deps |
|---|---|---|
| **The Settings account row** | D5 — the control is inert in both directions and its state has no writer. `DOS-fleet-link-surface` (wave 3) already owns this subject. | That item. |
| **A vault call that a person can retry** | The `Attention` row states a failed deposit; acting on it means pressing Deposit again. A row that offers the retry itself is a surface nothing draws. | This item. **P2.** |
| **`ProgressEndpoint` renamed to what it now is** | Finding 3 — one helper, two routes, a name from one of them. | This item. **P3, cosmetic.** |
| **An end-to-end deposit against a real server** | Finding 4 — needs a deployment this repo does not have. | `apps/api` deployment. |

---

## Triage — 2026-08-12

**Ready for Implementation Plan**

**Sentinel review:** S2 — Approve with assumptions. Security-adjacent rather than
governance-adjacent: this feature moves a provider key from a Mac to a server that can
read it, which is a disclosure the product has already written and tested
(`VAULT_DISCLOSURE`, pinned in two languages). What is new is the client that performs
it. No regulated-disclosure surface, so no legal overlay; the S2 bar is met by the
two-sentinel leak sweep (A3) and the one-place-only credential assertion (A2).

**Cross-family spec review:** `codex: opted out (ORCHESTRATOR.md "Fleet policy") → claude`.
This fleet runs Anthropic-only because every such call would transmit an unreleased
product to a third party. The in-family review ran instead; it is weaker evidence than an
out-of-family one and that is recorded rather than hidden. This is the repo's declared
correct outcome, not a degradation.

**UI & logic preview** *(rough sanity check — is this the surface area you expected?)*

- **Where it shows up:** the Mac's Settings → *Keys for cloud runs* board *(customer-facing
  — an existing surface whose controls begin working)*. No new screen. Nothing on the
  phone, web app or admin console changes.
- **What users will see:**
  - Pressing **Deposit…** and confirming now actually deposits: the row goes to a working
    state, then reads **Held** with the masked key and when a cloud run last used it.
  - **Revoke…** now actually revokes, and the row reads **Revoked** with the date.
  - A deposit that could not be made says so in the attention list, and the board keeps
    what it last knew rather than resetting to "Not deposited".
  - A Mac that has never been told stays "has not been told" — it never claims a key is
    absent on the strength of never having asked.
- **Behaviour changes:** the vault board stops being decorative. Nothing else on the Mac
  changes; runs, budgets, reports and offline behaviour are untouched.
- **Design reference:** `dossier-macos-mock.html` §`#vault`, plus the two frames §4 adds.

**Assumptions**

- `[Experience]` A failed deposit keeps the board's last-known state rather than blanking it. *(blanking would invite re-depositing a key that is already held)*
- `[Experience]` "Never asked" and "no key deposited" stay different on screen. *(collapsing them makes the product claim something it has not checked)*
- `[Data & scope]` `attachFleet` is left untouched for its owning item rather than made to refuse. *(a second opinion about fleet linking is worse than an inert row)*
- `[Data & scope]` The provider plaintext is read at send time from the Keychain and never stored by the coordinator. *(its lifetime is one function)*
- `[Operations]` Every vault call is best-effort; no tick ever waits on one. *(offline is the free tier)*
- `[Operations]` A 401 from the vault rejects the credential through the same latch progress uses. *(two handlers would disagree about whether this Mac is paired)*
- `[Compliance]` Neither the device credential nor the provider key may reach any diagnostic, and the assertion carries two sentinels with negative controls. *(the diagnostic surface is a leak path by construction — pairing's finding 3)*

**Ledger row this item would have written, had the ledger not been the orchestrator's:**

`| DOS-mac-networking | The Mac performs what it records | 2026-08-12 | Ready for Plan |`

## Plan — 2026-08-12

Implementation plan: `docs/plans/plan-DOS-mac-networking.md` (Plan size: Standard, lower
end — six slices, Swift plus one mock file). Every path the plan names was verified
present or absent before the status moved.

---

## Progress — delivered

Seven slices on `feature/DOS-mac-networking`, each committed as it went green.

| Slice | What |
|---|---|
| Transport | `VaultTransport` after `ProgressTransport`'s shape, its recording fake, the real `URLSession` one, and `VaultBoard` — the wire's board turned into the shell's. |
| Coordinator | Every guard, and the whole lifetime of the one plaintext held inside one function. |
| Intent | `depositKey` and `revokeKey` stop being consumed-and-dropped. |
| Projection | `vault:` through `RunEngine.publish` → `StatusProjection.compose`; the tick refreshes and publishes. |
| Sweep | Ten paths against **two** sentinels, with negative controls; the one-place-only credential scan. |
| Frames | The two states a networking path introduces, in the mock. |
| End to end | Eight tests from an intent file on disk to the wire and back to `status.json`. |

### What the build found that the spec did not predict

**The `Authorization` scan found the truth rather than what the spec guessed.**
§5 A2 was written expecting `CloudVaultTransport` and `CloudProgressTransport`.
The scan reported `ProgressTransport.swift` and `VaultTransport.swift` — and no
`PairingTransport.swift`, because **pairing is the one exchange that happens
before this Mac has a credential**. That is the whole of what
`DOS-mac-pairing-redeem` exists to fix, so pairing sets no header at all. The
test now asserts two files and says why the third is absent; a version that had
expected it would have been asserting that an unauthenticated call
authenticates.

**A refusal had two producers and would have been invisible rather than absent.**
The coordinator first posted every synchronous refusal to its own notice list
*and* returned it to `IntentRouter`, which carries it through
`TickReport.refusals`. `HostNotices` deduplicates by message, so the duplicate
would never have shown — the bug would have been real and unobservable. Only
failures that arrive **after** the request left, which have no outcome to return
to, go through the notice list now.

**The pre-existing exhaustive switch caught the two new outcomes**, exactly as
`IntentRouterTests` was written to. It is the second time this round that a
totality assertion has done its job rather than being noise.

### Verification record

Every gate run in this worktree at `feature/DOS-mac-networking`, and **never
concurrently** — the machine was at high load from work outside this fleet.

| Gate | Command | Result |
|---|---|---|
| JS workspace | `pnpm exec turbo run lint typecheck build test --force` | `Tasks: 24 successful, 24 total` · **`Cached:  0 cached, 24 total`** · exit 0 |
| dossier-kit + typefaces | `pnpm swift:gate` | `Executed 290 tests, with 0 failures` · `Executed 21 tests, with 0 failures` |
| macOS | `pnpm swift:gate` | **`Executed 1017 tests, with 0 failures`** · `** BUILD SUCCEEDED **` |
| iOS | `pnpm swift:gate` | `Executed 75 tests, with 0 failures` ×2 · `** TEST SUCCEEDED **` |
| Swift gate overall | `pnpm swift:gate` | exit 0 · zero lines matching `with [1-9]+ failures` |
| `apps/api` + `packages/contract` (A11) | `git diff --numstat <base>..HEAD -- …` | **`0`** |
| `packages/mcp` | `git diff --numstat <base>..HEAD -- packages/mcp` | **`0`** |
| No TypeScript at all | `git diff --numstat <base>..HEAD -- '*.ts' '*.tsx' '*.mjs' '*.json' '*.js'` | **`0`** |
| Orchestrator-owned files + `DESIGN.md` + the pairing mock | `git diff --numstat …` | **`0`** |
| Mock, light | `node scripts/contrast-sweep.mjs … light` | 589 nodes, **0 real failures**, both controls CAUGHT, theme read back `light` |
| Mock, dark | `node scripts/contrast-sweep.mjs … dark` | 589 nodes, **1** — the `dossier.` logotype full stop at 3.51 that DESIGN.md §2 exempts. The unmodified file measures the same **1** over 570 nodes, so the 19 new nodes introduce none. |

macOS went 976 → 1017 (+41). `swift test` printed
`Test run with 0 tests in 0 suites passed` three times beside those counts — the
documented green zero, recorded so a reader knows it was seen and not mistaken
for the result.

**The leak sweep is mutation-verified.** Making `deposit(provider:)` append the
provider key to a notice turned **6 of the 10** red; it was then reverted and the
suite is green. A does-not-contain that cannot fail is not a check.

`external-model-clis: off` — **codex: opted out (ORCHESTRATOR.md "Fleet policy") → claude.**
Every review pass here was in-family, which the repo's marker makes the correct
outcome rather than a degradation.

### One unrelated fragility observed while gating, not fixed here

`apps/admin` emits `Ecmascript file had an error` during `admin:build`, tracing
through `apps/admin/lib/auth-admin.ts` to `./redis`. The task still reports
successful and the gate is 24/24 at exit 0, so it is a diagnostic rather than a
failure — but a build that prints an error and succeeds is the shape of a gate
that will one day lie. This branch changes no TypeScript at all (0 diff lines),
so it is pre-existing and belongs to `apps/admin`'s owner.
