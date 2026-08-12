# plan-DOS-mac-pairing-redeem — the Mac redeems its own code

**Spec:** `docs/specs/spec-DOS-mac-pairing-redeem.md` · **Plan size:** Standard (lower end)
**Branch:** `feature/DOS-mac-pairing-redeem` · **Worktree:** `.worktrees/DOS-mac-pairing-redeem`
**Written:** 2026-08-12

Swift only. This branch changes **no TypeScript** — `apps/api` and `packages/contract`
are read as a contract and never edited (spec A11).

---

## 1. Where this lands, and the one architectural fact that shapes it

The shell records intents and never performs them; `IntentRouter` in the host is the
only consumer of `~/.dossier/intents/`. Pairing is two HTTP requests, so it takes the
shape `depositKey` already has — except this is the first kind that routes to **real
work** rather than to `ownedElsewhere`.

That splits the feature across a process seam that is really a tick seam: the button
writes an intent, the host picks it up on its own five-second tick, performs the two
calls, and writes the credential. **The result travels back through shared state in
`AppCore`, not through a new channel** — `ShellStore` already reads
`DeviceCredential.shared.state` directly on its own tick (`ShellStore.swift:166`,
`:263`), so a credential that lands is visible within one tick with nothing new built.
Only the *in-flight* and *refused* states need a new holder, because neither is in the
Keychain.

`ShellSection.fleet` currently renders `EmptyStateCopy("Only this Mac", action: nil)`
plus *"This section is the shell. DOS-pairing fills it in."*
(`AppCore/Presentation/SectionCatalog.swift:98`, `DossierUI/Window/RootWindow.swift:252`).
This item makes the **pairing half** of that section real and leaves the fleet *list*
— other devices, rename, unpair — to `DOS-pairing`, so the shell line stays.

## 2. Slices

Each is independently committable and green on its own. Commit as each goes green.

### Slice 1 — the installation id (`AppCore`)

`AppCore/State/ShellSettings.swift`: add `Keys.installationId = "shell.installationId"`
and an `installationId` accessor that mints once and persists. Generated with
`SystemRandomNumberGenerator` via the existing `DeviceCredential.randomToken()` shape
(43 chars base64url, inside the contract's 8–128) — not `Int.random`, not a modulo over
an alphabet. **Not** the Keychain: it is documented by `apps/api` as *"trusted for UX
and NOT for security"*, and the credential service is cleared by unpair, which would
silently reset this Mac's attempt budget (spec D8).

`Tests/AppCoreTests/`: minted once, stable across reads, length inside 8–128, absent
before first use.

### Slice 2 — `PairingTransport` (`DossierRunLifecycle/Host/PairingTransport.swift`)

Modelled on `ProgressTransport.swift` in the same directory, deliberately and closely:

- A protocol with two methods, `issue` and `redeem`, each **non-throwing and
  `Void`-returning by signature** with a `@escaping @Sendable` completion — so "pairing
  never blocks or fails a tick" is a property of the type.
- `RecordingPairingTransport`: records every request, answers from a scripted outcome,
  and carries a **`stalls` flag** copied from `RecordingProgressTransport` — that flag
  is what makes the A5 concurrency test possible (hold request one open, fire request
  two).
- `CloudPairingTransport`: `URLSession.dataTask(...).resume()`, no `await`, no
  semaphore. URL built with `URLComponents.percentEncodedPath` appended to the
  endpoint's existing path (the self-hosted `/api` prefix case `ProgressTransport`
  records), `Content-Type: application/json`, **no `Authorization` header** — both
  routes are called by a device that has no credential yet, which is the whole point.
- Result types: `IssuedCode` (codeId, code, issuedAt, expiresAt, fleetId) and a
  `RedeemOutcome` enum whose failure case carries the contract's five reasons plus a
  transport case. Decoded with `JSONDecoder`; **redeem answers HTTP 200 for domain
  refusals**, so the body's `ok` discriminator is read, not the status code.

Tests in `DossierRunLifecycleTests`: request shape, path building against an endpoint
with a path prefix, decode of each `ok:false` reason, and a body that is not JSON.

### Slice 3 — `PairingCoordinator` (`DossierRunLifecycle/Host/PairingCoordinator.swift`)

The decision half, and where every guard lives.

`start()` takes an `NSLock` and, **inside it**, checks both the stored credential bytes
and the in-flight flag, then sets in-flight. Doing both under one lock is the point —
checking the store and then setting the flag in two steps is the TOCTOU that lets a
double-press create two fleets (spec D5, A5):

1. `DeviceCredentialStore.credential() != nil` → refuse `.alreadyPaired`. Reads the
   **stored bytes**, never `DeviceCredentialState`, so a `rejected` credential also
   refuses (spec D4, A4).
2. already in flight → refuse `.alreadyPairing`.
3. `ProgressEndpoint.resolve(settings.endpointURL)` is nil → refuse `.badEndpoint`,
   **no request built** (A9).

Then `issue` → on success `redeem` with `kind: "mac"`, the machine name truncated to 60,
and the installation id. On `ok:true`, `DeviceCredential.adopt(credential)` — **the
write is the commit point and happens before the intent is consumed** (spec D6) — then
clear in-flight and publish the fleet id. On any failure, clear in-flight, store
nothing, and publish the sentence (A6: one distinct sentence per reason, mapped
exhaustively over the enum so a new reason stops it compiling).

`AppCore/State/PairingState.swift` (new): a lock-guarded shared holder mirroring
`DeviceCredential.shared` — `.idle`, `.pairing(step: String)`, `.refused(String)` — read
by `ShellStore` on the tick it already runs. It holds **no credential and has no case
that could carry one**.

Tests: each guard, the happy path, each refusal reason, and A5 via the stalling
transport asserting exactly one `issue` call across two concurrent starts.

### Slice 4 — the intent (`AppCore` + `DossierRunLifecycle`, one commit)

`Intent.Kind.pairThisMac`, and the `IntentRouter` route that calls the coordinator.
These land together because the router's switch is **total** — adding the kind alone
stops the package compiling, which is the guard working as designed.

`IntentRouter.Outcome` gains `.pairingStarted` and `.refusedPairing(String)`. Neither
carries a credential and there is **no case, parameter or payload key in this feature a
credential could occupy** — the same absence-is-the-enforcement rule `IntentPayload`
states for provider keys (spec D7, A7). `Outcome` reaches `RunHost.TickReport`, which is
a diagnostic surface, so this is a leak path closed by construction rather than by care.

**No new `IntentPayload` key.** The intent carries nothing: the coordinator reads the
machine name, the endpoint and the installation id from state the host already holds.

Tests: routing dispatches to the coordinator; the payload-key list stays exhaustive
(extend the existing `VaultDepositTests`-shaped assertion).

### Slice 5 — the pairing panel (`AppCore/Presentation` + `DossierUI`)

`AppCore/Presentation/PairingPanelModel.swift`, beside `AccountRowModel.swift` — a pure
state machine over `(DeviceCredentialState, PairingState)` producing exactly the five
states the mock draws, testable with no SwiftUI:

| Mock frame | Model state | Renders |
|---|---|---|
| unpaired | `.unpaired` | empty state, one primary action — the section's **one red fill** |
| in flight | `.pairing(step)` | pulsing dot, one mono step line, **no bar and no percentage**, action disabled |
| paired | `.paired(fleetId)` | this machine's row + the fleet id in mono. **No credential, in any state** |
| refused | `.refused(sentence)` | error wash + chip + mono evidence, **no red fill**, a retry |
| already paired | `.alreadyPaired` | the same action visible and **disabled with its reason stated** |

`DossierUI/Fleet/PairingPanel.swift` renders it, reusing `Primitives.swift` and
`Theme.swift` and following `VaultRow.swift`, which is the established
"unavailable action stays visible with its reason" precedent. Rendered above the Fleet
section's existing empty state in `RootWindow.swift`; the *"This section is the shell"*
line stays, because the fleet list is still `DOS-pairing`'s.

Tests in `AppCoreTests` (the model, exhaustively) and `DossierUITests` (the panel
renders each state).

### Slice 6 — the button (`AppMain/ShellStore.swift`)

`ShellStore` publishes `pairingState` on the same five-second tick that already
publishes `credentialState`, and gains a `pairThisMac()` that **writes the intent and
nothing else** — no `URLSession` in this target (A8). It sets `PairingState.pairing`
optimistically so the press is acknowledged immediately rather than after up to one
tick; the host overwrites the step as it progresses. If the host never picks the intent
up the state reads "requested", which is true.

### Slice 7 — the security sweep (A7)

One test file carrying a **known sentinel credential**, driving every failure path —
success, each of the five refusal reasons, transport failure, bad endpoint,
already-paired, already-pairing — and asserting the sentinel appears in **no** intent
file, outcome, published state, panel model, rendered string, or `status.json`. Plus a
**negative control** that deliberately places the sentinel where the sweep looks and
proves the assertion fails — copied from `packages/app-mcp`'s shape, because an
assertion never seen to fail is not a check. A source scan asserts the shell target
gains no `URLSession` and that `kSecClassGenericPassword` still appears in exactly the
two existing backends.

## 3. Out of scope — and checked against the spec

Every line below is already an explicit "Out" in spec §3, so nothing is narrowed here:
joining an existing fleet from a second Mac (deferred child 1); an unpair control
(deferred child, and spec §6.1 flags it as newly urgent); the Bonjour/LAN transport;
the fleet *list* with other devices, rename and unpair; and any edit to
`apps/api`, `packages/contract`, `packages/mcp`, `LEDGER.md`, `ORCHESTRATOR.md`,
`design/DESIGN.md`, or any mock but `dossier-pairing-mock.html`.

**Scope-narrowing check (mechanical):** every triage assumption maps to a slice —
1→§2.5 model states, 2→slice 5, 3→slice 3 (store nothing on failure), 4 and 5→slice 3
guards, 6→slice 3 name truncation, 7→slice 3 single-flight, 8→slice 3 endpoint guard,
9→slice 7. No assumption is unplanned.

## 4. Parity inventory

Not applicable: this adds a path the product does not currently serve — nothing pairs a
Mac today — so no existing behaviour, guard, or accounting is being replaced or routed
around. The three seams it switches on (progress reporting, agent mode, vault deposit)
already have their own guards and are not touched.

## 5. Gates

- **Swift:** `pnpm swift:gate`. Grep `Executed [0-9]+ tests` and report those numbers —
  swift-testing prints `Test run with 0 tests in 0 suites passed` beside the real
  XCTest counts, and reading the tail shows a green zero.
- **JS workspace:** `pnpm exec turbo run lint typecheck build test --force` from the repo
  root. Assert the **`Cached:  0 cached`** line, not the task count. Expected to be
  unaffected — this branch changes no TypeScript, which is itself asserted.
- **Isolation:** `git diff --numstat <base>...HEAD -- packages/mcp apps/api packages/contract | wc -l`
  must be `0`.
- **Design:** `node scripts/contrast-sweep.mjs <file-url> light|dark` — already run and
  green on the mock (light 285/0; dark 285/2, both the `dossier.` full stop DESIGN.md
  exempts as a logotype; the unmodified file measures the same 2 over 224 nodes).
- **No Playwright here.** `apps/macos` is XCTest; `acceptance-e2e` covers `apps/web` and
  `apps/admin` only (`ORCHESTRATOR.md`, "How this repo differs"). The acceptance stage
  for this item is the Swift suite plus the rendered-mock sweep.

## 6. Plan review gate

**Mechanical path check — every existing path this plan names, verified present:**
`AppCore/State/ShellSettings.swift`, `AppCore/State/DeviceCredentialStore.swift`,
`AppCore/State/IntentWriter.swift`, `AppCore/Presentation/SectionCatalog.swift`,
`AppCore/Presentation/AccountRowModel.swift`,
`DossierRunLifecycle/Host/ProgressTransport.swift`,
`DossierRunLifecycle/Host/IntentRouter.swift`, `DossierUI/Settings/VaultRow.swift`,
`DossierUI/Components/Primitives.swift`, `DossierUI/Tokens/Theme.swift`,
`DossierUI/Window/RootWindow.swift`, `AppMain/ShellStore.swift`. Marked
**to be created**: `PairingTransport.swift`, `PairingCoordinator.swift`,
`PairingState.swift`, `PairingPanelModel.swift`, `Fleet/PairingPanel.swift`.

**Cross-family review:** `codex: opted out (ORCHESTRATOR.md "Fleet policy") → claude`.
This fleet is Anthropic-only because such a call would transmit an unreleased product to
a third party. The in-family review ran instead, on Opus at high effort — weaker
evidence than out-of-family, recorded rather than hidden, and the repo's declared
correct outcome rather than a degradation.

**Rendered-appearance claims:** the five UI states are **MEASURED** — rendered from
`dossier-pairing-mock.html` §3 at 1280px in both themes and screenshotted this session,
not read off source.
