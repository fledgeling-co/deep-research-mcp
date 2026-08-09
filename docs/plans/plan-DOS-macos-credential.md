# plan-DOS-macos-credential

**Spec:** `docs/specs/spec-DOS-macos-credential.md` · **Tier:** Standard
**Branch:** `feature/DOS-macos-credential` · **Worktree:** `.worktrees/DOS-macos-credential`

Four slices, each self-contained and committed as its gate goes green.

---

## Slice 1 — the store

**New:** `apps/macos/Sources/AppCore/State/DeviceCredentialStore.swift`

```
KeychainDeviceCredentialBackend : SecretBackend      // service app.dossier.mac.device-credential
                                                     // AfterFirstUnlockThisDeviceOnly (D3)
DeviceCredentialStore                                // read/write/clear + accessToken()
DeviceCredential (final class, Sendable)             // the ONE reader the seams take
    .current   -> String?     nil when absent OR rejected
    .reject()                 the 401 latch (D5) — does not delete
    .isRejected / .rejectionReason
    .accessToken -> String    minted once, stored, stable
    .clear()                  unpair: removes credential AND token
```

- `AppCore` because every other target depends on it and none needs a copy (D1).
- Reuses the `SecretBackend` protocol already in `ProviderKeyStore.swift`; the
  Keychain backend is new only because the **service** and the **accessibility
  class** differ (D2, D3).
- Accessibility asserted on the attribute dictionary, iOS's precedent — a suite
  that touches the real login Keychain prompts on CI and pollutes a developer's
  keychain.
- Token: 32 bytes from `SystemRandomNumberGenerator`, base64url, minted on first
  read and written back, so a second read returns the same value (A11).

**New tests:** `Tests/AppCoreTests/DeviceCredentialStoreTests.swift`,
`Tests/AppCoreTests/DeviceCredentialTests.swift` → A1, A2, A3, A7, A8, A11.

**Gate:** `pnpm macos:gate`.

---

## Slice 2 — progress reporting

**Edit:** `DossierRunLifecycle/Host/RunProgressReporter.swift`

- `cloud(...)` gains a `credential: DeviceCredential` parameter defaulting to the
  shared one, and its closure becomes `{ credential.current }`.
- The private `credentialRejected` Bool is replaced by the shared latch. The
  guard order, the sentences and the counts stay byte-identical:
  `"The fleet rejected this Mac's credential."`, `"No usable endpoint is
  configured."`, `"This Mac is not paired with a fleet."`
- `received(.unauthorised)` calls `credential.reject()` — still the only handler.

**Risk to watch:** `RunProgressReporter` is `@unchecked Sendable` and the ledger
is touched from two queues. `DeviceCredential` takes its own lock; the reporter
must not hold its recursive lock across a call into it, or the two lock orders can
be taken in opposite directions. Keep every `credential.*` call outside
`lock.withLock`.

**Tests:** extend `RunHostProgressTests` → A4, A5, A7. Existing assertions
(suppression sentences, `progressReportErrors`, disown-on-404, ceiling hold-back)
must stay green unchanged — that is the proof the policy moved rather than
changed.

---

## Slice 3 — agent mode

**Edit:** `AppMain/ShellStore.swift`, `AppMain/App.swift`, `DossierRunLifecycle/AppMCPHostController.swift`

- `ShellStore` builds `hostSettings` for real:
  `cloudURL` from `settings.endpointURL`, `deviceCredential` from
  `credential.current`, `accessToken` from `credential.accessToken`. Returns `nil`
  only when the credential is absent or rejected, so `AppMCPHostController` keeps
  its one refusal sentence for that case.
- Rejection gets its own sentence rather than reusing `credentialMissing` — "the
  fleet rejected it" and "there isn't one" are different facts and the person can
  act on only one of them. Added to `AppMCPHostRefusal` so the plan owns every
  sentence, as it already does.
- `copyAgentConfig()` is replaced by `AppMCPHostPlan.clientConfigJSON(token:)`
  (D7). It stays gated on `.listening`.

**Tests:** `AppMCPHostControllerTests` gains credential-present/absent/rejected
cases; new `Tests/DossierRunLifecycleTests/ShellStoreAgentConfigTests.swift`
covers the snippet → A6, A9, A10.

**Watch:** `AppMain` is not an SPM target — `swift build` does not compile it.
`macos:gate` (xcodebuild) is the only thing that does, and it caught a missing
import for three commits during `DOS-macos-settings-wires`.

---

## Slice 4 — the vault row

**Edit:** `AppCore/State/VaultDisclosure.swift` (one sentence beside
`unconfiguredReason`), `DossierUI/Settings/VaultRow.swift` (one branch),
`AppMain/App.swift` (pass the position in).

- The row takes an optional `unpairedReason: String?`. When set it renders through
  the **existing** `acceptingDeposits == false` path — same `✕`, same tone, same
  suppression of `Deposit…`. No new state shape, no new control (D8).
- `AccountRow` untouched (D8).

**Tests:** `Tests/DossierUITests/VaultRowTests.swift` (or extend the existing
Settings suite) → A4.

**Design check:** Settings keeps one filled proof-red per viewport; the new
sentence is a stated reason in the row's existing tone, not a chip, not `--info`,
and there is no terminal block in Settings.

---

## Gates, in order, before reporting ready

1. `pnpm macos:gate` — grep `Executed [0-9]+ tests`, not the swift-testing zero.
2. `pnpm kit:test` — `packages/dossier-kit` is untouched but shares the Swift gate.
3. `pnpm gate --force` — assert `Cached: 0 cached`, not the task count.
4. `pnpm mcp:gate`.
5. `git diff --numstat <base>..HEAD -- packages/mcp | wc -l` → `0`.
6. `git status --porcelain --untracked-files=all` → clean.

Clear `.build` / DerivedData before diagnosing any failure in a file this branch
never touched: a stale object file linking against a memberwise init that gained a
parameter fails the **link**, not the compile.
