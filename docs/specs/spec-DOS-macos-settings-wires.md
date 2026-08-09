# spec-DOS-macos-settings-wires — three built capabilities the Mac cannot reach

**Id:** DOS-macos-settings-wires · **Surface:** macos (`AppCore`, `DossierUI`, `AppMain`) · `contract` (one fixture)
**Priority:** P2 · **Status:** In review
**Brief:** `docs/features-to-triage/DOS-macos-settings-wires.md`
**Deferred by:** `DOS-fleet-account-link` §13, `DOS-key-vault` §12, `DOS-app-mcp-publish` §7 (DC-4)
**Design authority:** `design/DESIGN.md`; behaviour authority `design/mocks/html/dossier-macos-mock.html`

---

## 1. The problem, stated precisely

Three features finished their macOS work and stopped one step short of a call
site, each because the Settings surface was held by a live sibling:

| Built and tested | Where it lives | What is missing |
|---|---|---|
| `FleetLinkState`, `accountDetail`, `offersAttach` | `packages/dossier-kit/Sources/DossierKit/FleetLink.swift` | Nothing renders it |
| The vault vocabulary and disclosure | `packages/contract/src/vault.ts` | The Mac has no deposit flow at all |
| `AppMCPHostPlan`, `AppMCPHostSupervisor` | `apps/macos/Sources/DossierRunners`, `…/DossierRunLifecycle` | Nothing calls `start`, and nothing stops it at quit |

The third is the sharpest: `AppMCPHostSupervisor` is complete, spawns through the
existing `ProcessSpawning` seam, and is covered by `AppMCPHostSupervisorTests` —
and no line in the app constructs one. A supervisor with no caller is a process
that never starts and, more quietly, one that could never be stopped either.

There is also a claim that is not currently checkable. The Cloud sync row says
keys "sync to **your account**". `DOS-fleet-account-link` §8 identified that as a
claim about a fleet that may have no account, decided the model but deferred the
row. Until something states the fleet's actual position, the only sentence the
Mac shows on the subject may be false.

## 2. What this item is not

It is **not** a networking item. `apps/macos` contains no `URLSession` — a fact
`SyncGate.swift` records as a grep — and this item does not add one. Every wire
here goes through a channel that already exists:

- state **in** through `status.json` (`StatusSnapshot`), which the shell reads;
- requests **out** through `intent.json` (`IntentWriter`), which the shell writes;
- the local server through `ProcessSpawning`, which already exists.

That is `ShellStore`'s discipline, and it is the reason a wedged UI cannot damage
a run. A Settings toggle that itself performed an HTTP `PUT`, or itself spawned
Node, would be the first control in this app that could hang on somebody else's
binary.

## 3. Decisions

### D1 — The account row states the position; it does not link

`DOS-fleet-account-link` §8: the Mac holds a device credential and has no account
session, so it **cannot** link, and inventing a session would contradict "an
account is an upgrade, not a precondition" (APPS-00). The row therefore renders
`FleetLinkState.accountDetail` — already written and already tested in
`DossierKit` — and, where `offersAttach` is true, records an `attachFleet` intent
that moves the person to the web. `seePlans` is the precedent: *"Recorded rather
than opened here, so the shell keeps its one rule."*

`ownedElsewhere` offers no control, because `offersAttach` is false for it and a
button whose only outcome is the same refusal is worse than none.

### D2 — Not knowing is a fourth state, and it is drawn

`StatusSnapshot.account` is optional. `nil` means the host has not told this Mac
anything, which is the state every existing installation is in and the state a
fresh install is in for its first tick. It renders as its own sentence rather
than defaulting to `unlinked` — "not attached to an account" and "we have not
checked" are different facts, and the first is a claim we would not have earned.

This is the same refusal `VAULT_ENTRY_STATES` makes by keeping `revoked` distinct
from `absent`.

### D3 — A deposit is an intent, and it never carries the key

The payload is the provider id and the acknowledged disclosure version. The key
itself is already in this Mac's Keychain and the host reads it from there.

`providerKeyChanged` set this precedent in the same file: *"an intent is a plain
JSON document in a directory the writer polls, and a secret in one is a secret on
disk in the clear"*. The deposit sheet therefore has **no text field**. There is
nowhere on this screen to paste a key, which is what makes "the Mac never becomes
a second place a key is entered" structural rather than a habit.

Carrying `acknowledgedDisclosure` in the intent — rather than letting the host
supply it — is deliberate: the version records *which text the person actually
read*, and the host cannot know that. The server refuses a stale value, so a Mac
whose sheet has fallen behind is refused rather than silently accepted.

### D4 — The disclosure list is rendered, not re-typed

`VaultDisclosure` in `AppCore` mirrors `VAULT_DISCLOSURE`, pinned to it by a new
`packages/contract/src/vault.fixtures.json` and `VaultDisclosureTests`, exactly as
`SyncScope` is pinned by `sync.fixtures.json`. Without the pin, the Mac could show
four claims while the server enforced five, and every suite on both sides would
stay green.

### D5 — Agent mode is a preference; a controller owns the process

The toggle writes `ShellSettings.agentModeEnabled` and reads published state. It
does not call `supervisor.start`. `AppMCPHostController` — owned by `ShellStore`,
in the position and for the reason `HostTicker` owns `RunHost` — plans, starts,
stops, and republishes. Stopping is wired to `ShellStore.stop()` and to
`applicationWillTerminate`, so quitting the app does not leave a Node process
holding port 8788.

A refusal from `AppMCPHostPlan.plan` (no Node, no credential, bad port) is shown
as its stated `message`. The plan already wrote every one of those sentences.

### D6 — The supervisor's transcript is not a terminal block

`AppMCPHostSupervisor.recentOutput` is diagnostics from a server that is
listening, not the output of a run that is executing. DESIGN.md reserves the dark
terminal block for the latter, so the row renders its last line as mono faint
text and the failure as a `ShellNotice` wash. This is the rule that is easiest to
break here, because the content genuinely is console output.

## 4. Scope

**In:** `apps/macos/Sources/AppCore` (`StatusSnapshot` additive fields,
`VaultDisclosure`, `ShellSettings`, `Intent`), `apps/macos/Sources/DossierUI/Settings`,
`apps/macos/Sources/AppMain` (`AppMCPHostController`, `ShellStore`, `App.swift`),
`packages/contract/src/vault.fixtures.json` + its pin test,
`design/mocks/html/dossier-macos-mock.html` (committed first, alone).

**Out:** any `URLSession`; the host side that consumes the new intents
(`DOS-macos-progress` owns the run host this round); unlinking a fleet
(`DOS-fleet-account-link` finding 4, `DOS-admin`'s); `packages/mcp` (0 diff).

## 5. Acceptance criteria

| # | Criterion | Where it is proved |
|---|---|---|
| A1 | The fleet's account position is stated for all four cases, including "not known" | `AccountRowTests` |
| A2 | Only `unlinked` offers an attach control | `AccountRowTests`, over `FleetLinkState.allCases` |
| A3 | A deposit is refused a path to a plaintext key: no intent kind carries one | `VaultDepositTests` — the payload keys are asserted exhaustively |
| A4 | The Mac's disclosure is the contract's disclosure | `VaultDisclosureTests` against `vault.fixtures.json`; `vault.test.ts` pins the fixture to `VAULT_DISCLOSURE` |
| A5 | The deposit sheet cannot confirm without the current disclosure version | `VaultDepositTests` |
| A6 | The agent-mode toggle starts and stops a supervisor and never spawns from the view | `AppMCPHostControllerTests` with a fake spawner |
| A7 | Quitting stops the server | `AppMCPHostControllerTests` — `stop()` terminates the group |
| A8 | A status file written before these fields still decodes with its budgets, fleet and spend | `StatusSnapshotCompatibilityTests` |
| A9 | One filled proof-red per new viewport; no terminal block in Settings | `SettingsAccentTests` |

---

## 6. Verification record

Every gate run in this worktree, at `f9a4c21`+, on `feature/DOS-macos-settings-wires`.

| Gate | Command | Result |
|---|---|---|
| JS workspace | `pnpm exec turbo run lint typecheck build test --force` | `Tasks: 24 successful, 24 total` · **`Cached: 0 cached, 24 total`** |
| `@dossier/contract` | `npx vitest run` | `Test Files 16 passed (16)` · `Tests 606 passed (606)` |
| dossier-kit | `pnpm kit:test` | `Executed 285 tests, with 0 failures` |
| typefaces | `pnpm typefaces:test` | `Executed 21 tests, with 0 failures` |
| macOS | `pnpm macos:gate` | `Executed 719 tests, with 0 failures` · `** BUILD SUCCEEDED **` |
| iOS | `pnpm ios:gate` | `Executed 60 tests` ×2 (iPhone, iPad) · `** BUILD SUCCEEDED **` |
| Published engine | `pnpm mcp:gate` | `Test Files 120 passed (120)` · `Tests 2684 passed | 2 skipped` |
| `packages/mcp` isolation | `git diff …--numstat -- packages/mcp \| wc -l` | **`0`** |

macOS went 624 → 719 (+95). Contract 16 files, 606 tests.

`external-model-clis: off` — **codex: opted out.** Every review pass here was
in-family, which the repo's marker makes the correct outcome rather than a
degradation.

### Two the gates caught that a build did not

1. **`swift build` compiles the SPM targets and not `AppMain`.** `App.swift`
   was missing `import DossierRunLifecycle` and `swift build` was green for
   three commits; `xcodebuild` inside `macos:gate` is what failed. The gate the
   root `CLAUDE.md` warns about lying is not the only one worth running twice.
2. **The `Starting` chip was spending `--info`.** DESIGN.md re-scopes that token
   to provenance in this product and says explicitly that it "is never a run
   status" — and a blue chip on a server that is coming up is the obvious thing
   to reach for, which is why the rule names it. Found by reading the rule
   against the code rather than by any gate, and now pinned by
   `testNoNewSettingsRowSpendsTheProvenanceTone`.

## 7. What is wired and what is still a seam

The three wires are real end to end on the shell's side. One thing is not, and
it is stated rather than papered over:

**This Mac has no device-credential store.** `grep -rn "deviceCredential"
apps/macos packages/dossier-kit` returns only `AppMCPHostPlan`'s own parameter —
`DOS-pairing` owns where a credential would live and has not landed a Mac-side
reader. `ShellStore` therefore passes `hostSettings: { nil }`, and turning agent
mode on shows `AppMCPHostRefusal.credentialMissing.message`: *"This Mac has no
device credential yet. Pair it first; the server speaks to the deployment as
this device."*

That is a seam, not a stub. The toggle, the preference, the reconcile, the plan,
the spawn through `ProcessSpawning`, the loopback binding, the readiness line,
the stop at quit — all of it runs and is tested against a fake spawner. Inventing
a credential here would have meant inventing the Keychain service name and
storage contract that `DOS-pairing` is going to define, and then having two.

## 8. Deferred children

| Child | Why |
|---|---|
| The host halves of `attachFleet`, `depositKey` and `revokeKey` | `IntentRouter` consumes all three and names their owners. The Mac records the request; nothing yet performs it, because performing it is an HTTP call and `apps/macos` has no networking path. |
| A Mac-side device-credential reader | `DOS-pairing`'s. §7. It is the one thing between agent mode and a running server. |
| An agent access token, generated and stored | `AppMCPHostSettings.accessToken` has no source either. Not worth building before the credential, since the plan refuses on the credential first. |
| Populating `StatusSnapshot.account` and `.vault` | The shell reads both and renders all their states. The writer is the run host's, which `DOS-macos-progress` holds this round. |
| Unlinking a fleet | `DOS-fleet-account-link` finding 4 — a destructive billing operation with no designed surface. `DOS-admin`'s. |
