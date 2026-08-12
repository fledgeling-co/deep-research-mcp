# spec-DOS-mac-unpair — the Mac can pair and cannot leave

**Id:** DOS-mac-unpair (pre-allocated by `ORCHESTRATOR.md`; not taken from the ledger)
**Surface:** macos + design · **Priority:** P1 · **Status:** Ready for Work
**Created:** 2026-08-12 · **Last updated:** 2026-08-12
**Brief:** `docs/features-to-triage/DOS-mac-unpair.md`
**Deferred by:** `spec-DOS-macos-credential.md` §8 (second row) and
`spec-DOS-mac-pairing-redeem.md` §6.1 / §7 (first row), which names it *"the immediate
next child, and it is small"*
**Design authority:** `design/DESIGN.md`; behaviour
`design/mocks/html/dossier-pairing-mock.html` §6 (four frames, committed `0897dbc`)
**Integration branch:** `ai/monorepo-and-design-contract`

---

## 1. The gap

`DOS-mac-pairing-redeem` gave the Mac a way into a fleet. Its own review said the rest:
*"This feature creates a state with no exit."* `DeviceCredential.clear()` is built,
tested, and **has no caller anywhere in the app** — `grep -rn '\.clear()' apps/macos
packages/dossier-kit` returns the definition at `DeviceCredentialStore.swift:174`, the
second at `:300`, and the one call between them at `:301`. Nothing else.

Before pairing shipped this cost nothing: a Mac that could never pair could never be
stuck. It is not free now.

The mock has been promising the control for a wave. §3's fifth frame tells a paired Mac
to *"Unpair this Mac first if you mean to move it"*, and `PairingPanelModel
.alreadyPairedReason` ships that same sentence in the app today, pointing at a control
that does not exist.

## 2. Decisions

### D1 — Unpair is a direct local call, not an intent

Pairing took the intent shape because `ShellStore`'s rule is that controls record intents
and never execute, and pairing is two HTTP requests: a wedged or force-quit window must
not damage work in flight.

Unpair is neither of those things. It is two Keychain deletes — synchronous, local, and
incapable of blocking. `DeviceCredentialStore`'s own header already settles the question
rather than leaving it open: *"This file stores, reads and removes; it opens no socket,
and `ShellStore`'s rule — the shell reads status and writes intents — is untouched by a
Keychain lookup."*

Routing it through an intent would be **strictly worse**, not merely heavier. `IntentRouter`
runs on `HostTicker`'s five-second tick, so the credential would survive up to five seconds
after the person pressed the button, while the panel — which re-resolves from
`hasStoredCredential` on that same tick — went on saying paired. A person who unpaired
would watch nothing happen. The direct call has no such gap: `ShellStore.refresh()`
already re-resolves the pairing panel from stored bytes, and `ShellStore.swift:281` already
carries the comment *"a Mac paired — or unpaired, or rejected — while the window is open
corrects itself"*.

No new `Intent.Kind`. `IntentRouter`'s switch is untouched.

### D2 — This Mac cannot detach itself from the fleet, and the confirmation says so

`DELETE /v1/devices/:id` exists on `apps/api` (`devices.controller.ts:61`), is
device-authenticated, and is fleet-scoped. It is nonetheless **unreachable from this Mac**,
and three independent facts make it so:

| Fact | Evidence |
|---|---|
| The Mac never learns its own device id | `RedeemOutcome.paired` carries `fleetId` and `credential` and nothing else (`PairingTransport.swift:96`); `RedeemEnvelope` has no `deviceId` field to decode |
| The Mac never reads the fleet | `GET /v1/fleet` has no caller in `apps/macos`; the only `URLRequest`s in the app are progress, pairing and vault |
| The server-side self marker is not visible here | `isSelf` is computed in `devices.service.ts:190` for the fleet view — a view this Mac never fetches |

So unpairing removes this machine's **proof of membership** and tells the fleet nothing.
The device row stays. The phones keep listing it. A confirmation implying a clean exit
would be false, so the sheet states it as the thing that cannot be undone from here, and
the server-side detach becomes a deferred child rather than a silent omission.

Building the detach into this item was rejected: it needs a fleet read, a device id the
Mac would have to persist as a second authority beside the credential, and a new
transport — and `DOS-admin-fleet-detach` is live on that surface this round.

### D3 — What `clear()` removes, established rather than assumed

The brief asks for this to be established rather than trusted, so it is, by reading the
two implementations end to end:

**Inside the blast radius** — exactly three things:

1. Keychain account `paired-device-credential`, under service `app.dossier.mac.device-credential`.
2. Keychain account `app-mcp-access-token`, under the same service.
3. The in-memory `rejected` latch, reset by `DeviceCredential.clear()` at `:300`.

**Outside it** — everything else, each for a structural reason rather than by luck:

| Not removed | Why it cannot be |
|---|---|
| Provider keys and their budgets | `ProviderKeyStore` uses service `app.dossier.mac.provider-key`; the query is keyed on service, so a different service is a different query |
| Everything in `ShellSettings`, **including `shell.installationId`** | `UserDefaults`, not the Keychain. See D4 |
| Reports already on this Mac | Files under `ShellPaths.reportsDirectory`; `ReportLibrary` reads them off disk and has no `URLSession` and no credential |
| Anything server-side | No route is called. D2 |

### D4 — The recovery-attempt budget is outside the blast radius, and a test now says so

The brief is right that nothing enforced this, and slightly wrong about the shape of the
hazard, which is worth stating precisely because it changes the fix.

`ShellSettings.swift:144-148` does not merely *name* the hazard — it records the decision
that avoided it: the installation id *"lives here, in ordinary settings, and **not** in the
credential Keychain … that store is cleared by unpair — which would silently reset this
Mac's attempt budget every time somebody unpaired."* `spec-DOS-mac-pairing-redeem` D8 made
the same call. So the budget is already out of the blast radius by construction.

What was missing is the enforcement. A comment is not a guard, and nothing failed if
somebody moved the key. So this item adds the assertion rather than moving anything:
`clear()` is called on a store sharing a backend with settings, and the installation id is
asserted **identical across it**. The test carries a negative control — the same assertion
against a value deliberately written into the credential service, which must not survive —
so a probe that could never fail is not mistaken for a passing one.

### D5 — The access token goes with the credential, and that is a consequence worth stating

`clear()` deletes both accounts, so unpairing also removes the bearer an agent presents to
this Mac's local MCP server. `DeviceCredential.accessToken()` mints a fresh one on next
use, which means **an agent config still holding the old token stops being let in**, with
nothing on screen explaining why.

This is the least obvious line in the confirmation and the one most likely to cost somebody
an afternoon, so it is stated. It is also the clearest argument for D6's structural pin: it
is a consequence that exists only because of *which accounts* `clear()` happens to delete.

### D6 — The disclosure is pinned to the code, after `SyncScope`

`SyncScope` exists because *"a summary satisfies 'states what will be uploaded' on the day
it is written and stops being true the first time a field is added"*, and it is pinned to
the array the uploader walks so the two cannot diverge.

The same failure is available here and is worse: a third account added to `clear()` would
be removed silently while the sheet went on naming two. So `UnpairScope` is a data list in
`AppCore` that the sheet renders, and its removed-entries carry the Keychain account each
one describes. A test drives `clear()` through a **recording backend**, captures the
accounts actually deleted, and asserts that set equals the set the disclosure names.

That makes "states what is lost, accurately" a property of the code rather than a promise
about copywriting: adding an account to `clear()` fails the suite until the sheet names it.

### D7 — Unpair is offered on stored bytes, which is the same predicate the pair guard reads

Pair is refused while bytes are present. Unpair is offered while bytes are present. One
predicate — `DeviceCredential.hasStoredCredential` — drives both, so the two controls
cannot disagree about whether this Mac is paired.

The asymmetry that falls out of it is the point, and it is the mock's fourth frame: on a
**rejected** credential, pair stays disabled and unpair stays enabled. Pairing on the
strength of a 401 that may clear by itself would start a second fleet; unpairing is a
person choosing to leave, and is safe whether the credential was revoked or refused for a
bad minute.

Nothing in the guard changes to achieve this. `hasStoredCredential`, `PairingCoordinator`,
and `PairingPanelModel.resolve`'s existing `hasCredential` parameter are untouched — the
new field reads the value that is already there.

### D8 — Unpairing twice is not an error, and neither is unpairing a revoked Mac

Both fall out of what is already built and neither needs a code path of its own:
`KeychainDeviceCredentialBackend.delete` treats `errSecItemNotFound` as success (*"Deleting
something already absent is the outcome the caller wanted"*), and `clear()` swallows what
is left with `try?`. A revoked credential is byte-identical to a live one, so removing it
is the same two deletes.

They are asserted rather than assumed, because "it is idempotent" is exactly the kind of
claim that is true until a caller adds a guard in front of it.

## 3. Scope

**In:** `UnpairScope` and the confirmation model in `AppCore`; `offersUnpair` on
`PairingPanelModel`; the control and its sheet in `DossierUI`; the `ShellStore` method that
calls `clear()` and refreshes; §6 of the pairing mock; and their suites.

**Out, and why:**

- **Removing this Mac's row from the fleet server-side.** D2. Deferred child 1.
- **Re-pairing into the *same* fleet after unpairing.** `POST /v1/pairing/codes` with no
  credential mints a new fleet, so pairing after unpair is a new fleet by construction.
  Rejoining needs the code-entry surface `spec-DOS-mac-pairing-redeem` D1 defers. Child 2.
- **Any change to the re-pair guard.** D7. `hasStoredCredential` reads stored bytes and
  keeps reading stored bytes; asserted at 0 diff lines over `PairingCoordinator.swift`.
- **`apps/api`, `packages/contract`, `packages/mcp`.** No route changes; asserted at 0 diff
  lines.
- **`Ledger.swift`, `packages/contract/src/budget.ts`, and every period/budget type** — a
  sibling runner owns them this wave.
- **`design/DESIGN.md`, `ORCHESTRATOR.md`, `docs/features-to-triage/LEDGER.md`,
  `orchestrator-hierarchy.html`** — not this item's to write.

## 4. Acceptance criteria

| # | Criterion | Proved by |
|---|---|---|
| A1 | A paired Mac offers exactly one unpair control, and it calls the existing `clear()` — no second credential path, no new store | model tests + a source scan for `SecItemDelete` / backend count |
| A2 | Taking it leaves no credential and no access token, and the panel says unpaired **without waiting for a tick** | a store test over a recording backend + a `ShellStore` test asserting the panel after the call |
| A3 | **The confirmation names what is removed, and the list is pinned to what `clear()` actually deletes** — a third account fails the suite until it is named | `UnpairScope` vs. the accounts a recording backend captures |
| A4 | The confirmation's retained claims are true: provider keys, the installation id and on-disk reports all survive | one assertion per claim, over the same `clear()` call |
| A5 | **Unpair does not reset the recovery-attempt budget** — `installationId` is identical across `clear()`, with a negative control proving the assertion can fail | D4 |
| A6 | Unpair is offered exactly when bytes are stored, including when the credential is **rejected**, where pair is simultaneously refused | resolve tests over `.absent` / `.present` / `.rejected` |
| A7 | Unpairing twice is not an error, and neither is unpairing a Mac whose credential was already revoked | idempotence tests |
| A8 | **The re-pair guard is byte-for-byte unchanged** and still reads stored bytes rather than the state enum | `git diff --numstat` = 0 over `PairingCoordinator.swift` + the existing guard tests still green |
| A9 | The credential never reaches the sheet, a diagnostic, or any rendered surface — there is no field it could occupy | a sentinel sweep over the new types |
| A10 | The sheet spends no proof-red fill, and the section's one red moment stays on *Pair this Mac* | a source scan over the new view + the mock's own frames |

## 5. Assumptions carried

1. **Unpair is local by necessity, not by preference** (D2). If a fleet read arrives later,
   the honest sentence in the sheet is the thing that changes.
2. **The report count comes from the listing the Reports section already renders**
   (`ShellStore.reports`). Before it loads, the sentence names no number rather than
   guessing one.
3. **The fleet id is shown only when this launch did the pairing** — `PairingState
   .lastFleetId` is memory-only, unchanged here.
4. **No confirmation typing gate.** The action is reversible in the sense that matters —
   nothing is destroyed on the server and nothing on this Mac but two secrets — so a
   type-the-name gate would be theatre. The disclosure is the safeguard.

## 6. What checking the brief against the tree found

1. **The brief's central claim holds.** `clear()` exists at `:174` and `:300`, is covered by
   `DeviceCredentialStoreTests`, and has no caller in the app. No unpair control exists in
   any view.
2. **The attempt-budget hazard was already designed around, and the brief reads it as open.**
   The comment at `ShellSettings.swift:147` is the *record of the decision that avoided it*,
   not an unguarded hazard: the installation id is in `UserDefaults` and `clear()` only
   touches the Keychain. The brief's own fallback — *"or assert in a test that unpair leaves
   it standing"* — is therefore the whole of the work, and D4 does it. Nothing moves.
3. **A consequence the brief did not name, and it is the sharpest one.** `clear()` removes
   the agent access token as well as the credential (D5), so unpairing silently breaks any
   agent config holding the old bearer. It is now stated in the sheet.
4. **`DELETE /v1/devices/:id` exists and cannot be called from here** (D2). "What the paired
   phones see afterwards" has a definite answer and it is *nothing changes* — which is the
   opposite of what an unpair dialogue usually implies, and is why the sheet says so.

## 7. Deferred children discovered

| Child | Why | Suggested deps |
|---|---|---|
| **The Mac removes its own row from the fleet** | D2 — the route exists; the Mac needs a fleet read and its own device id to reach it. Until then an unpaired Mac lingers in every phone's list. | This item; overlaps `DOS-admin-fleet-detach` |
| **Re-pair into the same fleet after unpairing** | Pairing after unpair mints a *new* fleet. Rejoining needs the code-entry surface `DOS-mac-pairing-redeem` D1 defers. | The code-entry frame |
| **Tell the person their phones still list this Mac, after the fact** | The sheet says it before; nothing says it afterwards, and the unpaired empty state cannot know it across a relaunch. | Persisting a "left fleet X" breadcrumb, which is a second authority and needs its own argument |

---

## Triage — 2026-08-12

**Ready for Implementation Plan.**

**Cross-family spec review:** `codex: opted out (ORCHESTRATOR.md "Fleet policy") → claude`.
This fleet runs Anthropic-only; every such call would transmit an unreleased product to a
third party. The in-family review ran instead. It is weaker evidence than an out-of-family
one and that is recorded rather than hidden — the repo's declared correct outcome, not a
degradation.

**UI & logic preview**

- **Where it shows up:** the Mac's Fleet section, below the machine list, and a sheet.
  Nothing on the phone, the web app or the admin console changes.
- **What users will see:** on a paired Mac, one ghost *Unpair this Mac* control with a
  sentence naming the fleet and the three things that stop; pressing it opens a sheet
  listing what stays, what stops, and — in a warning block — the two facts that cannot be
  undone from this Mac; confirming returns the section to its unpaired state.
- **Behaviour changes:** a paired Mac can leave a fleet. Progress reporting, agent mode and
  cloud key deposits stop on that machine. The fleet itself keeps the machine's row, and
  pairing again starts a new fleet rather than rejoining the old one.

**Assumptions**

- `[Experience]` The control lives below the machine list, not on the row beside Rename.
  *(a destructive action a slipped click can reach is the failure mode)*
- `[Experience]` A disclosure sheet, not a type-the-name gate. *(nothing is destroyed
  server-side; the gate would be theatre)*
- `[Data & scope]` Unpair is local; the fleet keeps the row. *(the Mac cannot address
  itself — D2)*
- `[Data & scope]` Unpair is offered on a rejected credential while pair stays refused.
  *(leaving is safe; pairing on a 401 is not)*
- `[Compliance]` The confirmation states the loss accurately rather than reassuringly,
  including that re-pairing does not rejoin.

**Ledger row this item would have written, had the ledger not been the orchestrator's:**

`| DOS-mac-unpair | The Mac can pair and cannot leave | 2026-08-12 | Ready for Plan |`
