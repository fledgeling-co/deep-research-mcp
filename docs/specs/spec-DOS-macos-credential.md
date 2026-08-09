# spec-DOS-macos-credential — the Mac's device credential, read from one place

**Id:** DOS-macos-credential · **Surface:** macos (`AppCore`, `DossierRunLifecycle`, `DossierUI`, `AppMain`)
**Priority:** P0 · **Status:** In Review
**Brief:** `docs/features-to-triage/DOS-macos-credential.md`
**Deferred by:** `DOS-macos-progress` §12.1, `DOS-macos-settings-wires` §7/§8, `DOS-app-mcp-publish` DC-4
**Vocabulary owner:** `spec-DOS-pairing.md` §3.7 · **Design authority:** `design/DESIGN.md`;
behaviour `design/mocks/html/dossier-macos-mock.html`

---

## 1. The gap, measured

Three shipped features are switched off at one missing part, and each already has
the hole cut to the right shape.

| Seam | Where | What it does today |
|---|---|---|
| Progress reporting | `RunProgressReporter.cloud()` — `credential: { nil }` | Suppresses every report: *"This Mac is not paired with a fleet."* `CloudProgressTransport` has never made a request. |
| Agent mode | `ShellStore.init` — `hostSettings: { nil }` | `AppMCPHostController` publishes `.unavailable(AppMCPHostRefusal.credentialMissing.message)`. The supervisor never spawns. |
| Vault deposit / account row | `SettingsView` → `VaultRow`, `AccountRow` | Both record intents. `IntentRouter` consumes `depositKey`, `revokeKey` and `attachFleet` as `ownedElsewhere`. |

Measured rather than described:

```
$ grep -rn "deviceCredential" apps/macos packages/dossier-kit --include='*.swift'
apps/macos/Sources/DossierRunners/AppMCPHostPlan.swift   # the parameter, and nothing that supplies it
```

Nothing on this Mac stores, reads or produces a device credential. The iPhone has
held one since `DOS-pairing`: `apps/ios/Sources/App/Net/DeviceCredentialStore.swift`,
Keychain-backed, written by `AppStore.pair` and cleared by `AppStore.unpair`. The
Mac has the same need and no equivalent.

### 1.1 Why the Mac has none — the finding that fixes the scope

Reading `apps/api` settles what would otherwise be guesswork about whose job the
missing half is.

- `POST /v1/pairing/codes` (`OptionalDeviceCredentialGuard`) lets a device with no
  credential issue a code, and that call **creates the fleet** — `pairing.service.ts:94`
  mints `flt_…` when the caller has none. It returns `{ fleetId, code, codeId,
  issuedAt, expiresAt }`.
- `POST /v1/pairing/redeem` is the **only** route that mints a credential
  (`pairing.service.ts:237`), and it hands it to the **redeeming** device.

So a Mac that issues a code — which is exactly what the macOS mock's Fleet aside
draws — creates a fleet it cannot then authenticate to. Acquiring a credential
means *redeeming* one, which is an HTTP call plus a surface the mocks do not
draw. That is `DOS-pairing`'s Fleet section (`SectionCatalog.ownedBy(.fleet) ==
"DOS-pairing"`), and it is named as this item's first deferred child (§8).

**This item is the reader, the storage decision, and the three wirings.** The
brief draws that boundary in one line — *"a reader is not a network call"* — and
every one of its "done" bullets is about reading, removing, or what a rejection
means. `apps/macos` gains no `URLSession` it did not already have.

## 2. Decisions

### D1 — One store, one service, one reader

`DeviceCredentialStore` in `AppCore/State/`, beside `ProviderKeyStore`, because
`AppCore` is the target every other one depends on: `DossierRunLifecycle` (the
reporter and the host controller), `DossierUI` (the vault row) and `AppMain` (the
shell) all reach it, and none of them needs a copy.

It writes through the **existing** `SecretBackend` protocol. That is not reuse for
its own sake — `SecretBackend` exists precisely so a suite never touches the real
login Keychain, and a second protocol with the same four methods would be a second
answer to a question already settled.

Three storage choices would be this repo's two-device-tables mistake with a
credential attached, and the arbitration in `ORCHESTRATOR.md` already spent a
merge order on that lesson.

### D2 — A separate Keychain service from provider keys

`KeychainSecretBackend.service` is `app.dossier.mac.provider-key`. The credential
takes `app.dossier.mac.device-credential`.

One service with a reserved account name would work until something enumerated
it: `SecretBackend.accounts()` returns every account under the service, and a
device credential appearing in a provider-key listing is one refactor away from
being masked as `sk-••••3f9a`, offered as a key, or swept into a sync scan. The
kinds of secret are separated where the separation is enforced rather than
remembered.

### D3 — `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, and both halves earn it

*After first unlock*, not `WhenUnlocked`. The Mac's whole product shape is that it
keeps running with the window closed and keeps accepting jobs from paired devices
(`ShellAppDelegate`, R4). `HostTicker` fires every five seconds whether or not
anybody is at the machine, and a 4–60 minute research run is finished, and
reporting its terminal members, at exactly the hour the screen is locked. A
`WhenUnlocked` credential would make progress reporting silently stop on a locked
Mac — the state the feature exists to survive.

*This device only*, so the credential cannot ride an iCloud Keychain sync to a
second Mac. That machine never paired, the fleet's owner never saw it, and
`spec-DOS-pairing` §3.7 makes the credential the whole of a device's authority
over a fleet.

Provider keys take `WhenUnlockedThisDeviceOnly` and keep it: nothing spends a
provider key while the screen is locked, and the tighter class is free there.
The two attributes differ on purpose, and each one names its reason.

### D4 — Absent, rejected, and why "stale" is not a third local state

The brief asks what happens when the credential is absent, stale, or rejected.

| State | How it is known | What happens |
|---|---|---|
| **Absent** | `read()` returns `nil` — never written, or cleared | Every seam renders the sentence it already has. Nothing is sent, nothing queued, nothing is an error. |
| **Rejected** | the fleet answered `401`/`403` | Latched in memory. The seams read it as "no usable credential" and say the fleet rejected this Mac. The bytes stay on disk. |
| **Stale** | — | **Not locally detectable.** A credential revoked at the registry is byte-identical to a live one; there is no expiry in it and no local check that could tell them apart. |

Stating that plainly is the decision: staleness is discovered *only* as a
rejection, so the `401` handler is the entire staleness policy and there is
nothing to add for it. An expiry field or a periodic validity probe would be
inventing a check `apps/api` does not offer.

### D5 — A 401 has one meaning and one handler, and it does not delete anything

`RunProgressReporter` already owns the policy: `.unauthorised` latches
`credentialRejected`, appends *"The fleet rejected this Mac's credential."*, and
every later pass returns that as a suppression rather than retrying — because *"a
rejected credential does not become valid by being retried, and retrying one every
five seconds is a client attacking its own server."*

That policy is not duplicated and not re-litigated. It is **moved one level down**,
into `DeviceCredential`, so the reporter keeps the only handler while agent mode
and the vault row can see the result. The reporter's observable behaviour is
unchanged; its existing suppression sentences and counts are asserted before and
after.

**A rejection does not clear the Keychain.** A deployment that answers 401 through
a bad minute — a rolled signing secret, a misrouted proxy — would otherwise log
the Mac out permanently, and re-pairing needs a code somebody has to be present to
read aloud. Latch in memory, keep the bytes, and let unpair be the only deleter.
`PairingSecrets` being per-module made every request after a pair return 401
during `DOS-pairing`'s own build (its §"Defects found", 1) — that is the shape of
transient 401 this refuses to make destructive.

### D6 — The access token lands with the credential, because it is the next refusal

`AppMCPHostPlan.plan` checks the credential and then the access token; both
refuse. `DOS-macos-settings-wires` §8 deferred the token with its reasoning
stated: *"Not worth building before the credential, since the plan refuses on the
credential first."* That sequences it to land here — wiring the credential and
leaving agent mode refusing on the very next line would deliver a seam, not a
feature, and the brief's purpose is that the three features stop being dormant.

The token is **generated locally**, not fetched: 32 random bytes from
`SystemRandomNumberGenerator`, base64url, minted once on first use and stored in
the same Keychain service under its own account. It is the bearer an agent on this
machine presents to a loopback server; nothing outside this Mac issues or verifies
it, so there is nothing to ask anybody for.

Unlike the credential it is **rendered** — that is its whole job — and
`AppMCPHostPlan.clientConfigJSON(token:)` already builds the snippet that carries
it.

### D7 — The copied agent config authenticates

`ShellStore.copyAgentConfig` builds its own JSON by interpolation and emits no
`Authorization` header, while `AppMCPHostSupervisor` runs a server that requires
one (`DOSSIER_APP_MCP_HTTP_TOKENS`). Pasting today's snippet yields a client the
server refuses.

It is replaced by `AppMCPHostPlan.clientConfigJSON(token:)`, which was written for
this and is already tested — it carries the token, never the device credential,
and is built through `JSONSerialization` so a token containing a quote cannot
produce a snippet that is not JSON. The rule the current code got right is kept
and made structural: the credential is not reachable from that function at all.

### D8 — The vault row states the position rather than offering a deposit nothing can make

`VaultRow` already has this exact shape: when `status.acceptingDeposits == false`
it renders `status.unavailableReason ?? VaultDisclosure.unconfiguredReason` with a
`✕` and offers no `Deposit…` control. A Mac with no credential cannot deposit for
the same class of reason, so it takes the same path and one new sentence beside
`unconfiguredReason` in the file that already owns that copy.

No new screen, no new control, no new state shape — which is what keeps this
inside the mock. It is also the rule the fleet reviews on: an unavailable action
stays visible with its reason stated rather than silently failing.

The **account row is unchanged**. `AccountRow` renders `FleetLinkState` from the
status file, `nil` already means "we have not checked" (`DOS-macos-settings-wires`
D2), and a Mac with no credential is exactly a Mac nothing has told anything —
which is the sentence it already draws.

### D9 — The shell still only reads status and writes intents

`DeviceCredentialStore.read()` is a Keychain lookup. It opens no socket, spawns no
process and writes no file the host reads. `ShellStore` gains a reader and no new
kind of power, so the property that makes a wedged UI unable to damage a run in
flight is untouched.

## 3. Scope

**In:** `apps/macos/Sources/AppCore/State/DeviceCredentialStore.swift` (new),
`AppCore/State/VaultDisclosure.swift` (one sentence), `AppCore/State/StatusSnapshot.swift`
(nothing — read only), `DossierRunLifecycle/Host/RunProgressReporter.swift`,
`DossierRunLifecycle/AppMCPHostController.swift` (rejection is a refusal reason),
`DossierUI/Settings/VaultRow.swift` (one branch), `AppMain/ShellStore.swift`,
`AppMain/App.swift`, and their suites.

**Out, and why:**

- **Acquiring a credential** (`POST /v1/pairing/redeem` from the Mac, and the
  surface that collects a code). §1.1 — it is a network call and a screen the
  mocks do not draw. Deferred child 1.
- **The host halves of `depositKey` / `revokeKey` / `attachFleet`.** Each is an
  HTTP call owned by `DOS-key-vault` / `DOS-fleet-account-link`
  (`DOS-macos-settings-wires` §8). This item guarantees there will be one
  credential for them to read when they land, not a third.
- **Populating `StatusSnapshot.account` and `.vault`.** The run host's writer.
- **`packages/mcp`** — 0 diff, asserted.
- **`docs/features-to-triage/LEDGER.md`** — siblings are live on it.

## 4. Acceptance criteria

| # | Criterion | Proved by |
|---|---|---|
| A1 | One credential store, one Keychain service, one reader — no second storage anywhere in `apps/macos` | `DeviceCredentialStoreTests` + a source scan asserting `kSecClassGenericPassword` appears in exactly the two backends |
| A2 | The credential item is written `AfterFirstUnlockThisDeviceOnly`, and provider keys keep `WhenUnlockedThisDeviceOnly` | `DeviceCredentialStoreTests` over the attribute dictionaries |
| A3 | The credential service is not the provider-key service, and a credential never appears in a provider-key listing | `DeviceCredentialStoreTests` |
| A4 | With no credential every seam renders the sentence it already had, and nothing leaves the Mac | `RunHostProgressTests`, `AppMCPHostControllerTests`, `VaultRowTests` |
| A5 | With a credential, progress reports go out carrying `Bearer <credential>` | `RunHostProgressTests` via `RecordingProgressTransport` |
| A6 | With a credential and a token, agent mode plans and starts; with a credential and no token it refuses on the token | `AppMCPHostControllerTests` with a fake spawner |
| A7 | A 401 has one handler: the reporter latches, all three seams read "rejected", **and the stored bytes survive** | `DeviceCredentialTests`, `RunHostProgressTests` |
| A8 | Unpair removes it, read-after-clear is `nil`, every seam reverts, and clearing an absent credential is not an error | `DeviceCredentialStoreTests`, `DeviceCredentialTests` |
| A9 | The credential never reaches argv, an intent payload, `status.json`, or the copied agent config | `AppMCPHostPlanTests` (existing), `VaultDepositTests` (existing), `ShellStoreAgentConfigTests` |
| A10 | The copied agent config carries the access token in an `Authorization` header and is valid JSON | `ShellStoreAgentConfigTests` |
| A11 | The access token is minted once and is stable across reads | `DeviceCredentialTests` |

## 5. Assumptions carried

1. **The credential is an opaque UTF-8 string.** `pairing.service.ts` mints it
   through `issueCredential()` and stores only its HMAC; nothing on this side
   parses it, and nothing here should start.
2. **One fleet per device** (`spec-DOS-pairing` §6.4), so one stored credential
   with no fleet id beside it.
3. **The endpoint is already real.** `ShellSettings.endpointURL` defaults to
   `https://app.dossier.fledgeling.app` and `ProgressEndpoint.resolve` validates
   the scheme. Only the credential was missing.
4. **Rejection is per-process.** The latch is memory, cleared by a relaunch. A
   relaunched Mac tries once more and re-latches on the next 401, which costs one
   request and avoids persisting a verdict about somebody else's server.

---

## 6. Progress — delivered

Five slices on `feature/DOS-macos-credential`, each committed as it went green.

| Slice | What |
|---|---|
| The store | `DeviceCredentialStore` + `DeviceCredential`, over the existing `SecretBackend` seam, its own service, its own accessibility class, and the access token beside it. |
| Progress | `RunProgressReporter.cloud()` reads it; the 401 latch moved down into `DeviceCredential` with the reporter's behaviour pinned unchanged. |
| Agent mode | `ShellStore` supplies real `hostSettings`; the token is minted and stored; `copyAgentConfig` carries it in an `Authorization` header. |
| Vault | `VaultRow` states the unpaired position through the suppression path it already had. |
| Gap-fix | The credential's position is published on the status tick rather than read in a view body. |

### Three the build found that the plan did not

1. **`ShellStore.copyAgentConfig` emitted no `Authorization` header** while the
   server it names requires one (`DOSSIER_APP_MCP_HTTP_TOKENS`). Pasting that
   snippet produced a client the server refuses. It builds through
   `AppMCPHostPlan` now, which has no parameter a device credential could occupy.
2. **`ProgressLedger` adopts an already-settled run it has never seen**, so the
   first draft of "a credential that arrives after launch is used" asserted the
   wrong thing. The ledger is right: a Mac that pairs should not post a burst of
   its own history. The test now keeps the run live.
3. **`DeviceCredentialState` read in a SwiftUI body is a Keychain lookup on the
   render path.** Published on the five-second tick instead — the same judgement
   `SettingsView` already made about the skill digest, for a cheaper call.

## 7. Verification record

Every gate run in this worktree at `feature/DOS-macos-credential`.

| Gate | Command | Result |
|---|---|---|
| JS workspace | `pnpm exec turbo run lint typecheck build test --force` | `Tasks: 24 successful, 24 total` · **`Cached: 0 cached, 24 total`** |
| dossier-kit | `pnpm kit:test` | `Executed 285 tests, with 0 failures` |
| typefaces | `pnpm typefaces:test` | `Executed 21 tests, with 0 failures` |
| macOS | `pnpm macos:gate` | `Executed 793 tests, with 0 failures` · `** BUILD SUCCEEDED **` |
| iOS | `pnpm ios:gate` | `Executed 70 tests, with 0 failures` (iPhone, iPad) · `** BUILD SUCCEEDED **` · exit 0 |
| Published engine | `pnpm mcp:gate` | `Test Files 120 passed (120)` · `Tests 2684 passed \| 2 skipped` |
| `packages/mcp` isolation | `git diff --numstat <base>...HEAD -- packages/mcp \| wc -l` | **`0`** |
| Working tree | `git status --porcelain --untracked-files=all \| wc -l` | **`0`** |

macOS went 719 → 793 (+74). This branch changes **no TypeScript at all**:
`git diff --numstat <base>...HEAD -- '*.ts' '*.tsx' '*.mjs' '*.json'` is `0`.

`external-model-clis: off` — **codex: opted out.** Every review pass here was
in-family, which the repo's marker makes the correct outcome rather than a
degradation.

### Two unrelated fragilities observed while gating, not fixed here

1. **`packages/app-mcp`'s build fails when `packages/contract/dist` is absent.**
   Reproduced deliberately: `rm -rf packages/contract/dist && pnpm --filter
   dossier-app-mcp run build` exits 1. On a genuinely cold worktree the first
   `turbo … --force` failed at that task and every re-run passed 24/24 uncached.
   `DOS-app-mcp-publish`'s surface.
2. **`apps/api/src/push/notice.drain.spec.ts` is flaky.** One failure in a full
   forced run (`APNs session error: connect ECONNREFUSED 127.0.0.1:53428`),
   `48 passed / 886 tests` on every re-run. A mock APNs endpoint on an ephemeral
   port. `DOS-apns-resilience` / `DOS-delivery-observability`'s surface.

## 8. Deferred children

| Child | Why |
|---|---|
| **Acquiring a credential on the Mac** — redeem a code over the network and write it here | §1.1. `POST /v1/pairing/redeem` is the only route that mints one, and the Mac's collecting surface is `DOS-pairing`'s Fleet section, which the macOS mock draws only as an *issuer*. Needs a product decision — does the first Mac redeem its own code, or does `POST /v1/pairing/codes` start returning a credential to its issuer — before it is a wiring job. |
| **An unpair control on the Mac** | `clear()` is delivered and tested; the Fleet row that calls it is `DOS-pairing`'s, and `IntentRouter` already consumes `renameDevice` as that item's. |
| **The host halves of `depositKey` / `revokeKey` / `attachFleet`** | Unchanged from `DOS-macos-settings-wires` §8. Each is an HTTP call; they now have one credential to read. |
| **Rotating the agent access token** | Minted once and stable. A "regenerate" control is a Settings surface the mock does not draw, and nothing yet needs one. |
| **Surfacing a suppressed progress report** | Unchanged from `DOS-macos-progress` §12.5 — `TickReport.progressReportsSuppressed` still renders nowhere. |
