# plan-DOS-macos-settings-wires

**Spec:** `docs/specs/spec-DOS-macos-settings-wires.md` · **Tier:** Standard
**Branch:** `feature/DOS-macos-settings-wires` · **Worktree:** `.worktrees/DOS-macos-settings-wires`

Seven slices, each committed as it goes green. Slice 0 is already committed.

---

## Slice 0 — the mock (done, committed alone)

`design/mocks/html/dossier-macos-mock.html`: an Account row and an Agent-mode row
in `#settings`, a new `#vault` section (deposit sheet, per-provider Settings row,
revoke sheet, refused state), a nav entry, and the light-mode `--error-ink` token
DESIGN.md already specifies. Committed by itself, ahead of any code.

## Slice 1 — the contract fixture

- `packages/contract/src/vault.fixtures.json` — `{ disclosureVersion, disclosure[], vsSync, revokeNote }`.
- `packages/contract/src/vault.test.ts` — a block pinning the fixture to
  `VAULT_DISCLOSURE`, `VAULT_DISCLOSURE_VERSION`, `VAULT_VS_SYNC`,
  `VAULT_REVOKE_NOTE`. Mirrors `sync.test.ts`'s block.

Gate: `pnpm --filter @dossier/contract test`.

## Slice 2 — `AppCore`: the state the shell reads

- `StatusSnapshot.account: AccountPosition?` and `.vault: [VaultEntry]`, both
  through `decodeIfPresent`, both defaulted in `init`. `AccountPosition` wraps
  `DossierKit.FleetLinkState`; `VaultEntry` carries `provider`, `state`
  (`absent`/`held`/`revoked`), `detail`.
- Extend `StatusSnapshotCompatibilityTests` with a pre-this-feature document.

## Slice 3 — `AppCore`: the disclosure and the intents

- `Sources/AppCore/State/VaultDisclosure.swift` — `VaultDisclosureEntry`,
  `VaultDisclosure.all/version/vsSync/revokeNote`, sibling of `SyncScope`.
- `Intent.Kind` += `attachFleet`, `depositKey`, `revokeKey`.
  `IntentPayload` += `provider`, `acknowledgedDisclosure`.
- `VaultDisclosureTests` (fixture pin), `VaultDepositTests` (payload keys —
  A3/A5).

## Slice 4 — `DossierUI`: the account row

- `Settings/AccountRow.swift` — chip, `accountDetail`, attach control gated on
  `offersAttach`, and the nil sentence.
- `AccountRowTests` over `FleetLinkState.allCases` plus nil (A1, A2).

## Slice 5 — `DossierUI`: the vault rows and the deposit sheet

- `Settings/VaultRow.swift` — per-provider rows, `VaultDepositSheet` (list
  rendered from `VaultDisclosure.all`, proof-red confirm, no text field),
  `VaultRevokeSheet` (ghost).
- `SettingsAccentTests` — one filled proof per viewport, no terminal block (A9).

## Slice 6 — `AppMain`: agent mode

- `ShellSettings.agentModeEnabled` (default **off** — it opens a local port).
- `AppMain/AppMCPHostController.swift` — plans, starts, stops, republishes;
  seams for the spawner, the locator and the path check so the suite runs with
  no subprocess.
- `ShellStore` owns it; `stop()` stops it; `ShellAppDelegate.applicationWillTerminate`
  stops it (A6, A7).
- `Settings/AgentModeRow.swift` — toggle, state, endpoint, copy-config, refusal.
- `AppMCPHostControllerTests` with a fake spawner.

## Slice 7 — gates and the verification record

`pnpm gate --force` (assert `0 cached`), `pnpm swift:gate` (grep
`Executed [0-9]+ tests`), `pnpm mcp:gate`, and `git diff --stat` proving
`packages/mcp` is 0 lines. Append the record to the spec.

## Risks

- **`StatusSnapshot` is shared with `DOS-macos-progress`.** Both fields are
  additive and optional and land in `AppCore/State`, not in the run host's
  `StatusProjection`. A merge conflict, if any, is two adjacent additions.
- **`AppMCPHostController` lives in `AppMain`,** which is not an SPM target, so
  its tests cannot import it. Mitigation: the controller's decisions live in a
  `AppCore`-side policy type the tests do import — the same split `HostTicker`
  used when it mirrored `ShellStore.pollInterval`.
