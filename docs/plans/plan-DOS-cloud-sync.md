# plan-DOS-cloud-sync

**Spec:** `docs/specs/spec-DOS-cloud-sync.md` · **Branch:** `feature/DOS-cloud-sync`

Seven slices, bottom-up. The vocabulary before the crypto, the crypto before
either consumer, the mock before the screen that implements it. Each slice is
committed green.

---

## S0 — The mock the disclosure sheet does not have yet

`design/mocks/html/dossier-macos-mock.html` carries a cloud-sync row with an
`On` chip and nothing else. The sheet that states what will be uploaded — the
whole of A2 — is not drawn anywhere, and the mocks are authoritative on which
surfaces exist. So the mock moves first.

Adds, in the mock's own idiom (demo rail entry, hairline rows, mono labels):

- The **disclosure sheet**: the itemised upload list, the passphrase field, the
  plain sentence about a forgotten passphrase, and the two buttons.
- The row's **off** state (the default) and its **error** state.
- The **stated conflict rule**, in the sheet, because A4 asks for it to be
  stated somewhere a user reads.

Accent budget: the sheet's confirm is the viewport's single red fill. The error
state is `--error-wash` with an icon and label, never a red fill.

**Green when:** the mock renders in light and dark with 0 real contrast
failures, measured by rasterising and resolving each element's own painted
background, with a negative control proving the probe can fail.

## S1 — `packages/contract`: the vocabulary, and one new key state

New module `packages/contract/src/sync.ts`, exported from the barrel.

- `SYNC_SCOPE` — the enumerated upload set, each entry `{ id, label, detail }`.
  The uploader iterates it and the sheet renders it, so an undisclosed field is
  a compile error rather than a review miss (D5).
- `SEALED` brand + `sealedSecretSchema` — ciphertext, nonce, salt, kdf,
  iterations, version. Every string bounded (CP §1). **No plaintext field.**
- `syncEnvelopeSchema` — `{ version, fleetId, fields: Record<SyncFieldId,
  VersionedValue>, keys: Record<ProviderId, SealedSecret> }`.
- `mergeSyncState(a, b)` — per-field LWW, tiebreak on device id, pure.
- `SYNC_CONFLICT_RULE` / `BUDGET_CONFLICT_RULE` — the sentences the UI renders.
- `keyStorageStateSchema` gains `'synced'` (D2), and every consumer is made
  exhaustive rather than falling through an `else`.

Consumers to update in the same slice, because they are one import edge
(CP §5): `packages/app-mcp/src/render.ts` (its `else` currently mislabels
`synced` as "in the cloud"), `apps/web/app/budgets/budget-cards.ts`,
`apps/api/src/budgets/dto/budgets.dto.ts`, `apps/api/src/budgets/ports.ts`.

**Green when:** merge is commutative, idempotent and tiebreak-deterministic
under test; every `SYNC_SCOPE` entry has a non-empty disclosure; the barrel has
exactly one definition of each new name.

## S2 — `packages/contract`: seal and open, and the fixture

`packages/contract/src/sync-crypto.ts` — `deriveKey`, `seal`, `open`, on
`node:crypto` only. PBKDF2-HMAC-SHA256 600k, AES-256-GCM, parameters bound in
as AAD (D1).

Writes `packages/contract/src/sync.fixtures.json`: a known passphrase, salt,
nonce and plaintext, with the ciphertext the TypeScript side produces. This is
the file the Swift side must open.

**Green when:** round-trip holds; a wrong passphrase fails; a flipped
ciphertext byte fails; a rewritten `iterations` fails (the downgrade AAD binds
against); and `open` never returns a partial plaintext on failure.

## S3 — `packages/dossier-kit`: the Swift side opens what TypeScript sealed

`Sources/DossierKit/SyncSeal.swift` — CryptoKit `AES.GCM` and PBKDF2 through
CommonCrypto, plus `SyncEnvelope` / `SealedSecret` decoding.

`Tests/DossierKitTests/SyncSealTests.swift` reads
`packages/contract/src/sync.fixtures.json` — the same file `sync-crypto.test.ts`
reads — so the two implementations are pinned to each other rather than each to
itself (CP §6.10). This is the slice that proves a second Mac can actually open
what the first one sealed.

**Green when:** Swift opens the TypeScript fixture to the exact plaintext, and
Swift's own seal round-trips.

## S4 — `apps/api`: the envelope endpoint

`apps/api/src/sync/` — module, controller, service, port, memory + mongo stores,
following the shape `budgets/` already sets.

- `GET /v1/sync` and `PUT /v1/sync`, both `DeviceCredentialGuard`, both scoped
  on the credential's `fleetId` and never on a body field (CP §4 A01).
- The stored document's type has **no field a plaintext could occupy** (A7).
- `PUT` merges server-side with `mergeSyncState` so a stale client cannot erase
  a field it never knew about.
- Rate limited per route, writes lower than reads (CP §6.11).

**Green when:** a foreign fleet reads nothing; a concurrent pair of writes
converges to the merge function's answer; the store round-trips a sealed box
byte-identically.

## S5 — `apps/macos`: the toggle, the sheet, and the gate

`AppCore`:

- `CloudSyncSettings` — the toggle and passphrase state, **default off** (A5),
  alongside `ShellSettings` rather than inside it.
- `SyncGate` — the single chokepoint. Every outbound body passes through it and
  is scanned against every plaintext in the Keychain.
- `SyncEngine` — builds the envelope from `SYNC_SCOPE`, seals through
  `DossierKit`, and refuses to send until the disclosure is confirmed.
- `SyncTransport` protocol, so the suite drives a spy and the app drives
  `URLSession`. This is where the Mac's first egress lives, and it lives behind
  one seam on purpose.

`DossierUI`: the Settings row replaces the placeholder string, plus the
disclosure sheet built from `SYNC_SCOPE`, matching S0's mock.

**Green when:** off ⇒ the spy records zero requests; on ⇒ every body is
ciphertext and contains no plaintext; **the negative control refuses a body that
does contain one**; the sheet lists every scope entry; nothing uploads before
confirmation.

## S6 — `apps/web`: the `/claim` page

- `GET /api/reports/claimable` — count and preview of reports with `userId: null`
  only, so the button's number is true (A9). Session **and** device credential,
  matching the POST beside it.
- `app/claim/page.tsx` + client, drawn from the web mock's `/claim` panel.
- The A3 test: publish anonymously, capture the slug, claim, assert the slug is
  unchanged and the page still loads it as readable with `expiresAt` null.

**Green when:** the A3 test passes over a real in-memory Mongo, and an
unauthenticated or unpaired caller gets the refusal `lib/http.ts` already
defines rather than a new one.

---

## Order and why

S0 first because a screen with no mock is out of contract. S1 before S2 because
the crypto returns the vocabulary's types. S2 before S3 because the fixture is
TypeScript-authored and Swift-verified — the direction matters, since the web is
where a claim-and-restore flow will one day seal. S4 and S6 are independent of
each other; S5 needs S1–S3.

## Files a sibling may also touch

`apps/api/src/app.module.ts` (module registration) and `packages/contract/src/index.ts`
(barrel) — `DOS-auth-billing` is live. Both are append-only edits here.
