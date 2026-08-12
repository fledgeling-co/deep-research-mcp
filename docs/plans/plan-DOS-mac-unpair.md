# plan-DOS-mac-unpair — implementation plan

**Spec:** `docs/specs/spec-DOS-mac-unpair.md` · **Plan size:** Small (five slices, Swift only)
**Branch:** `feature/DOS-mac-unpair` · **Worktree:** `.worktrees/DOS-mac-unpair`
**Created:** 2026-08-12

---

## 1. What already exists, verified before this plan was written

| Path | State | Verified |
|---|---|---|
| `AppCore/State/DeviceCredentialStore.swift` | `clear()` at `:174` and `:300`; **no caller in the app** | `grep -rn '\.clear()'` returns three lines, one of them the internal call at `:301` |
| `AppCore/State/ShellSettings.swift` | `installationId()` in `UserDefaults` under `shell.installationId` | `:157` |
| `AppCore/Presentation/PairingPanelModel.swift` | `resolve(hasCredential:phase:fleetId:)`, four fields | present |
| `DossierUI/Fleet/PairingPanel.swift` | draws unpaired / pairing / paired; one `onPair` closure | present |
| `DossierUI/Window/RootWindow.swift` | `:214` constructs `PairingPanel`; explicit `public init` | present |
| `AppMain/ShellStore.swift` | `refresh()` re-resolves `pairing` from `hasStoredCredential` at `:284` | present |
| `AppCore/Sync/SyncScope.swift` | the disclosure-pinned-to-code precedent D6 follows | present |
| `Tests/AppCoreTests/` | `DeviceCredentialStoreTests`, `PairingPanelModelTests`, `SyncScopeTests` | present |
| `AppCore/State/UnpairScope.swift`, `DossierUI/Fleet/UnpairSheet.swift`, `Tests/AppCoreTests/UnpairScopeTests.swift` | **absent** — created here | `ls` |

No `AppMainTests` target exists, so `ShellStore.unpairThisMac()` is covered by the model
tests it delegates to rather than directly. Recorded rather than hidden.

## 2. Slices

Each is committed as it goes green.

### Slice 1 — `UnpairScope`, the disclosure pinned to what `clear()` deletes

`AppCore/State/UnpairScope.swift`. `UnpairScopeEntry { id, label, detail }`; a
`removed: [UnpairScopeEntry]` whose entries each carry the **Keychain account** they
describe; a `retained: [UnpairScopeEntry]`; and `irreversible: [String]` for the two
warning sentences.

Two removed entries, because `clear()` deletes two accounts and each has its own
consequence: the credential (progress reporting and cloud deposits) and the access token
(agent mode, and an agent config holding the old bearer).

`UnpairScopeTests` is the pin: a test-local recording backend wraps `InMemorySecretBackend`,
captures every `delete(account:)`, and asserts that set **equals** the accounts the
disclosure names. Adding a third account to `clear()` fails here until the sheet names it.
Production code gains no recorder.

### Slice 2 — the retained claims and the attempt budget (A4, A5, A7)

Assertions in `DeviceCredentialStoreTests`, each over one real `clear()` call:

- a provider key written through a `ProviderKeyStore` on a **separate** backend survives;
- `ShellSettings.installationId()` is **identical across `clear()`**, with a negative
  control — the same assertion over a value deliberately written into the credential
  service, which must not survive, so a probe that cannot fail is not read as a pass;
- `clear()` twice leaves the same state and throws nothing;
- `clear()` on a store holding a credential the fleet has revoked is the same two deletes.

### Slice 3 — `offersUnpair` (A6)

One field on `PairingPanelModel`, defaulted in the init so existing construction sites are
unchanged, set by `resolve` to `hasCredential` — the same stored-bytes predicate the pair
guard reads. Tests over `.absent`, `.present` and `.rejected`, the last asserting the
asymmetry: `pairingIsEnabled == false` and `offersUnpair == true` in the same model.

**Nothing in `PairingCoordinator.swift` or `hasStoredCredential` changes** (A8), asserted
at 0 diff lines.

### Slice 4 — the control and the sheet (A1, A9, A10)

`DossierUI/Fleet/UnpairSheet.swift` renders `UnpairScope` in the mock's order — stays,
stops, then the warning block — over a `ShellButton(style: .primary)` confirm and a
`.text` cancel. **No `.proof` anywhere in the file**, asserted by a source scan whose own
control requires the probe to find the `.proof` that is still on *Pair this Mac*.

`PairingPanel` gains `reportCount: Int?` and `onUnpair`, and draws the control below the
machine row behind a `HairlineDivider` when `model.offersUnpair`. `RootWindow` gains
`onUnpair:` and passes it; `App.swift` wires it to the store.

### Slice 5 — `ShellStore.unpairThisMac()`

`credential.clear()`, then `pairingState.publish(.idle)`, then `refresh()`. `.idle` so a
stale refusal from an earlier pairing does not survive as a notice on an unpaired panel;
**`lastFleetId` is deliberately not cleared**, because the mock's third frame draws the
`--info` note naming the fleet this launch just left.

## 3. The hazards this plan is built around

- **The defaulted-argument link failure.** `PairingPanelModel.init`, `PairingPanel.init`
  and `RootWindow.init` all gain parameters. Swift mangles default-argument presence into
  the signature, so every previously-compiled caller fails at *link* time naming an init
  that still reads correctly. The gate is therefore run cold over the three real build
  directories — `apps/macos/.build`, `packages/dossier-kit/.build`,
  `packages/typefaces/.build` — because `rm -rf .build` at the root deletes nothing.
- **The green zero.** `swift test` prints `Test run with 0 tests in 0 suites passed`
  beside the real XCTest counts. Every count below is read from `Executed N tests`.
- **Gate contention.** The Swift and JS gates are never run concurrently here.

## 4. Criteria → slice

| Criterion | Slice |
|---|---|
| A1 one control, existing `clear()`, no second store | 4, 5 |
| A2 no credential, no token, panel updates without a tick | 2, 5 |
| A3 disclosure pinned to the deleted accounts | 1 |
| A4 retained claims true | 2 |
| A5 attempt budget survives, with a negative control | 2 |
| A6 offered on stored bytes, including rejected | 3 |
| A7 idempotent, and safe on a revoked credential | 2 |
| A8 re-pair guard byte-for-byte unchanged | 3 (0 diff assertion) |
| A9 no credential on any new surface | 1, 4 |
| A10 no proof-red in the sheet | 4 |
