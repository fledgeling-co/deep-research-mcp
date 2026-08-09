# plan-DOS-key-vault — eight slices, bottom-up

Spec: `docs/specs/spec-DOS-key-vault.md`. Every slice is committed green.
Branch `feature/DOS-key-vault`, rebased onto `ai/monorepo-and-design-contract`.

## Slice 1 — the vault vocabulary in `packages/contract`

New `src/vault.ts`. Nothing here imports `node:crypto`; the barrel is consumed
by `apps/web` client components.

- `VAULT_DISCLOSURE_VERSION`, and `VAULT_DISCLOSURE` as an itemised list in the
  shape `SYNC_SCOPE` established — the sheet renders it and the server pins the
  version, so a disclosure that is not rendered cannot be acknowledged.
- `VAULT_VS_SYNC` — the sentence D8 requires, rendered on both disclosures.
- `VAULT_REVOKE_NOTE` — what a deletion cannot do.
- `vaultEntryStateSchema` (`absent | held | revoked`), `vaultEntrySchema`
  (state, `depositedAt`, `revokedAt`, `revokedReason`, `lastReleasedAt`,
  `lastReleasedRunId`, `releaseCount`, `maskedKey`), `vaultStatusResponseSchema`.
  **No field a plaintext could occupy**, the same property `SyncDoc` has.
- `depositKeyRequestSchema` — the one schema in this repo with a secret field.
  `key` is bounded and `acknowledgedDisclosure` is a literal of the version.
- `strongestKeyState(...)` — D2's ranking.
- `keyLocationLabel('held-in-cloud')` corrected; `keyStateDetail` added for the
  row's second line.

Also update `src/budget.ts`'s doc comment: it currently says `held-in-cloud`
is "declared with no producer in this item", which stops being true here.

## Slice 2 — routing by reachability

`src/credits.ts`:

- `isKeyReachable(state, execution)` — D3.
- `fundingFor` consults it; `keyUnreachableRefusalSchema` joins
  `fundingRefusalSchema` as a fourth arm; `fundingRefusalMessage` and
  `fundingRefusalProviders` gain their cases (the exhaustiveness defaults make
  this a compile error, not a search).
- `decideFunding` partitions `unreachable` beside `unfundable`.
- `credits.fixtures.json`: the row named "a keyed provider pays from its own
  key" carries `held-locally` on a **cloud** run and expects `key`. That is the
  decision being reversed, so the row becomes `held-in-cloud` and two rows are
  added — `held-locally` and `synced` on a cloud run, both refused. The fixture
  is read by Swift too, so slice 6 moves with this one.

## Slice 3 — envelope crypto in `apps/api`

`src/vault/vault.crypto.ts` and `vault.keyring.ts`. Server-only, so not in the
contract: no client mirrors it and the Mac never opens a vault box.

- Per-fleet DEK, AES-256-GCM, AAD `v | kekId | fleetId | provider` (D4).
- `VaultKeyringPort` with `EnvVaultKeyring` reading `DOSSIER_VAULT_KEK`.
  Missing → every deposit refused with a stated reason. No fallback.
- Tests: round trip; a box moved between fleets fails; a box moved between
  providers fails; a rewritten `kekId` fails; a wrong DEK fails; and a negative
  control proving the opener can still succeed.

## Slice 4 — `VaultModule`

`ports.ts` (`VAULT_STORE`, `VAULT_KEYRING`, `VaultDoc`), `vault.service.ts`,
`vault.controller.ts`, `dto/vault.dto.ts`, memory + Mongo stores, persistence
wiring, `app.module.ts` registration.

- `PUT /v1/vault/:provider` deposit · `DELETE /v1/vault/:provider` revoke ·
  `GET /v1/vault` status. Device-credentialled, fleet-scoped, rate-limited.
- `release()` has no controller (D7) and stamps the audit fields.
- `VaultDoc` holds `wrappedDek`, `kekId` and the sealed box; a revoked doc holds
  none of them and keeps its tombstone.

## Slice 5 — the derivation, and the routing consumed

`BudgetsService.rowsFor` and `keyStatesFor` overlay `held-in-cloud` from the
vault through `strongestKeyState`. `AdminService` reports the derived state.
Tests prove a deposit changes a budget row's `keyState` with no write to
`BudgetDoc`, and that a revoke changes it back.

## Slice 6 — the Swift mirror

`packages/dossier-kit`:

- `RunExecution`, and `Funding.source(for:execution:entitled:)`.
  **The mirror is currently wrong**: it takes no `execution` and answers
  `.credits` for `absent` on a *local* run by an entitled account — the exact
  failure the TypeScript parameter's doc comment says it exists to prevent. No
  fixture row exposed it because none combined local, absent and entitled.
  The new row does.
- `Funding.isReachable`, `KeyStorageState.locationLabel`, `strongest`.
- Vault status vocabulary for the phone.
- `apps/ios`'s `SpendScreen` renders `.heldInCloud` as "In the cloud"; corrected.

## Slice 7 — `/budgets` on the web

The mock puts the key-storage disclosure with the budgets, "where the keys are —
not in a settings page nobody opens", so that is where this goes.

- `lib/vault.ts` client for the API, `app/api/vault/[provider]/route.ts` BFF.
- A `KeyStorage` block on each budget card: the state, the detail, the deposit
  control behind the disclosure, the revoke control, the "last used" line.
- The viewport still declares **no filled proof-red moment** — the budgets board
  never had one and a deposit button is not where that changes.

## Slice 8 — the mock, and the record

Frames added to `dossier-web-mock.html` following the precedent `DOS-credits`
and `DOS-cloud-sync` set: the disclosure sheet, a held key, a revoked key.
`INDEX.md` records what was added and why. `.env.example` gains
`DOSSIER_VAULT_KEK`. Spec §8 filled. `LEDGER.md` row moved.

## Gates

`pnpm gate --force`, `pnpm swift:gate`, and `pnpm gate:all` at the end.
`packages/mcp` is verified at 0 diff lines.
