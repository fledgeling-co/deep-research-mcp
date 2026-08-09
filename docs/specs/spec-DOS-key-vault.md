# spec-DOS-key-vault — the producer `held-in-cloud` never had

**Id:** DOS-key-vault · **Surface:** api · web · contract · dossier-kit
**Priority:** P1 · **Status:** In review
**Brief:** `docs/features-to-triage/DOS-key-vault.md`
**Deferred by:** `DOS-cloud-sync`, `DOS-keys-budgets`

---

## 1. The problem, stated precisely

`keyStorageStateSchema` has carried `held-in-cloud` since `DOS-keys-budgets` and
**nothing can write it**. `setProviderKeyRequestSchema` refuses the value on the
wire by design ("accepting a state nothing can write would make the wire claim a
capability that does not exist"), and no server-side path produces it either. So
a subscriber who wants a cloud run to spend *their* provider account cannot have
one: the only cloud funding that works is credits, which spend ours.

The brief says the design tension is the work rather than an oversight, and it
is right. `DOS-cloud-sync` seals keys so **the server cannot open them**. Cloud
execution requires a key **the server can open**. Those two sentences cannot
both be true of one stored copy of one key.

There is also a **shipped defect** underneath it, found by reading the merged
routing rule rather than by running anything:

```ts
// packages/contract/src/credits.ts, before this item
expect(fundingFor('held-locally', 'cloud', true)).toBe('key');   // asserted as intended
```

`fundingFor` asks *is there a key*. For a cloud run the question that decides
whose money moves is *can the executor reach the key*, and those differ for two
of the four states. A key in a Mac's Keychain and a key sealed with a passphrase
the server never sees are both unreachable from a Vercel Sandbox. Today a cloud
run naming such a provider is cleared, reserved against that key's budget, and
allocated `source: 'key'` — a commitment against money that cannot be spent.
Nothing has burned because there is no cloud executor yet; the decision is
already wrong.

## 2. The resolution

**Holding a key for execution is incompatible with the privacy claim sync
makes, and the product says so** rather than reconciling it in a comment. The
two facts coexist as **two separate copies with two separate postures**, and no
UI is allowed to let one imply the other.

| | sealed (`synced`) | held (`held-in-cloud`) |
|---|---|---|
| Where the key material is | in your account, inside a box | in your account, in a vault we can open |
| Can we read it | **no** — the passphrase never leaves your Mac | **yes** — a sandbox has to make the paid call with it |
| What it is for | a second Mac or a phone obtaining the key | a cloud run spending your provider account |
| How it gets there | turning sync on | one explicit deposit, per key, after a disclosure |
| Can a cloud run spend it | **no** | yes |

The vault copy is **never derived from the sealed copy**, and that is provable
rather than promised: the server cannot open the sealed copy, so there is no
code path that could do it. A key reaches the vault only by being sent to
`PUT /v1/vault/:provider`, which is the one route in this product with a field a
secret can occupy.

## 3. Decisions

### D1 — The vault store is the producer, and `keyState` is derived, not stored

`held-in-cloud` is **overlaid onto `BudgetRow.keyState` at read time** from the
vault store. It is not written into `BudgetDoc.keyState`.

Writing it into the budget document would create a second copy of "is this key
in the vault", and the fleet has paid for that twice already — a duplicate
device model and a duplicate `RunTier`, both recorded in `ORCHESTRATOR.md`. The
vault owns the fact; everything else reads it.

`setProviderKeyRequestSchema` is **unchanged**: it still refuses `held-in-cloud`.
A client cannot forge the state, because the only thing that produces it is the
presence of ciphertext in a store the client cannot write except by depositing a
real key.

### D2 — Precedence, because a key can be in more than one place at once

A key can be in a Keychain, sealed in the sync envelope, and in the vault,
simultaneously. `keyStorageState` is one enum, so it has to answer one question,
and the question it answers is **the most consequential place money can be spent
from**:

```
held-in-cloud  >  synced  >  held-locally  >  absent
```

Exported as `strongestKeyState`, tested, and mirrored in Swift. The row's detail
line still names the other copies, so "held for cloud runs, and also sealed in
your account" is sayable — the enum is a ranking, not a claim that the other
copies do not exist.

Why `held-in-cloud` outranks `synced`: it is the state that changes what can
happen to the user's money without them present, and a disclosure that shows the
weaker fact when the stronger one is true is the mislabel D2 of
`spec-DOS-cloud-sync.md` exists to prevent, inverted.

### D3 — The routing rule asks reachability, not existence

New in `packages/contract/src/credits.ts`:

```ts
export function isKeyReachable(state: KeyStorageState, execution: RunExecution): boolean
```

- `local` — every non-`absent` state is reachable. Unchanged behaviour: a run on
  the user's own Mac spends their own key whether or not this service was ever
  told about it.
- `cloud` — **only `held-in-cloud`**. `held-locally` is in a Keychain the
  sandbox cannot reach; `synced` is sealed with a passphrase the server does not
  have.

A cloud run naming a provider whose key is present but unreachable is **refused**
with a new arm, `key-unreachable`, naming both ways out:

> Your Gemini key is on this Mac, and a cloud run cannot reach it. Hold it for
> cloud runs, or run this on a Mac that has it.

It is refused rather than quietly routed to credits. Credits exist because *we*
front the spend where the user has no key; drawing them for a user who has a key
and believes it is paying would override a decision they made — the same rule
`decideFunding` already applies to a breached budget ("credits never pay around a
ceiling the user set").

The arm is a fourth member of `fundingRefusalSchema`'s discriminated union, so
every consumer's exhaustiveness `default` makes handling it a compile error
rather than a review item.

### D4 — Envelope encryption, and an honest account of what it buys

At the first deposit a fleet gets a random 32-byte **data key**. Provider keys
are sealed under it with AES-256-GCM. The data key is itself wrapped under a
**key-encryption key** that lives outside the database, behind a port:

```ts
export interface VaultKeyringPort {
  readonly available: boolean;
  wrap(dataKey: Buffer): WrappedDataKey;          // { kekId, wrapped }
  unwrap(key: WrappedDataKey): Buffer | null;
}
```

The id comes back **with** the wrap rather than from a separate `activeKekId()`
accessor, which an earlier draft had. Two calls would let a caller wrap under
one key and record another — the shape of bug that survives every test and
surfaces the day somebody rotates.

The default implementation reads `DOSSIER_VAULT_KEK` (32 bytes, base64url). A
real KMS drops in behind the same port without the vault changing.

**Absent KEK fails closed.** With no `DOSSIER_VAULT_KEK` the vault refuses every
deposit and says why; it does not fall back to a hard-coded key, to plaintext,
or to a development shortcut. A vault that silently degrades is worse than no
vault, because the disclosure keeps claiming protection that stopped existing.
This is BP §5's "fail closed in prod" and §26's rule against a development
variant of a security control, applied to the most sensitive store in the repo.

**AAD binds `v | kekId | fleetId | provider`.** Without it, a row moved inside
the database — fleet A's ciphertext written into fleet B's row — would open, and
B's cloud runs would spend A's provider account under B's budget. Rebinding
makes that fail the tag rather than succeed quietly. Same reasoning as
`sync-crypto.ts` binding the KDF parameters.

**What this does not buy, stated in the spec rather than assumed.** Envelope
encryption defends a database dump. It does **not** defend a compromise of the
running API, because the API must be able to decrypt — that is the entire
purpose of the vault. There is no arrangement in which a server can execute with
your key and also cannot read it. The product says this in the disclosure.

### D5 — Break-glass is revocation, not recovery

The brief asks for a break-glass story. There is no honest recovery story, so
the answer is the other direction:

- `DELETE /v1/vault/:provider` **destroys the ciphertext immediately** and leaves
  a tombstone carrying `revokedAt` and a reason.
- The tombstone is not cosmetic. "Revoked" and "never deposited" are different
  facts, and collapsing them would silently return the row to a first-run state —
  the same mistake `sync-crypto.ts`'s `open()` refuses when it returns a reason
  rather than `null`.
- A revoked entry is **not** `held-in-cloud`, so the derivation in D1 falls back
  to the stored state and cloud runs naming that provider are refused by D3. That
  is acceptance A3, and it is a consequence of the model rather than a check
  someone remembered to write.
- The copy says the part a deletion cannot do: rotate the key at the provider
  too, because deleting our copy does not un-leak a key that may already have
  leaked.

### D6 — The disclosure is versioned, and the server enforces it

`PUT /v1/vault/:provider` requires `acknowledgedDisclosure: VAULT_DISCLOSURE_VERSION`.
A client that has not rendered the current disclosure cannot deposit, and when
the disclosure text changes the version bumps and stale clients are refused until
they update.

`DOS-cloud-sync` enforced the equivalent on the Mac
(`testNothingIsSentBeforeTheDisclosureIsConfirmed`). Moving it into the schema
makes "explicit, disclosed action" a property of the wire, which is what the
brief's first acceptance criterion actually asks for. It is not a security
control — a literal in a body is trivially forged — it is a *record*, and it is
the difference between four clients each remembering to show a sheet and none of
them being able to skip it.

### D7 — `release` is internal, audited, and has no controller

`VaultService.release(fleetId, provider, runId)` is the only method that returns
plaintext. No controller exposes it. Every release stamps `lastReleasedAt`,
`lastReleasedRunId` and increments `releaseCount`, which the UI renders as "last
used by a cloud run 2 hours ago" — the fact that makes the disclosure checkable
by the person who accepted it rather than only by us.

**Its production caller does not exist yet.** There is no cloud executor: the
run path returns actions, `DOS-run-host` owns the local host, and its cloud
sibling is not filed. Shipping the vault without `release` would make the
disclosure ("we can read this") a claim about the future; shipping `release`
without a caller is the same shape as the `held-in-cloud` this item exists to
fix. The second is the lesser fault, and it is recorded in §8 rather than hidden:
the vault is load-bearing today through the routing rule, which is what decides
whether a cloud run may proceed at all.

### D8 — The privacy claim, said in the product

One exported constant, `VAULT_VS_SYNC`, rendered verbatim on both the sync
disclosure and the vault disclosure:

> Sync seals your keys so we cannot open them. Holding a key for cloud runs is
> the opposite, and it is a separate copy: we can read that one, because a cloud
> sandbox has to make the paid call with it. Turning sync on never puts a key
> here.

`keyLocationLabel('held-in-cloud')` changes from **"in the cloud"** to
**"held for cloud runs — we can read it"**. The old string is the sentence that
lets a user who has read the sync disclosure conclude the two states share a
privacy posture. It is a real defect in shipped copy and it is fixed here rather
than filed.

## 4. Acceptance

| # | Criterion |
|---|---|
| A1 | A key reaches `held-in-cloud` only through `PUT /v1/vault/:provider` carrying the current disclosure version. No other route, and no side effect of enabling sync, can produce it. |
| A2 | The UI distinguishes sealed from held, in the words of D8, on every surface that renders a key state. |
| A3 | A cloud run using a held key is refused once the key is revoked, and the refusal names what to do. |
| A4 | A cloud run naming a provider whose key is `held-locally` or `synced` is refused with `key-unreachable`, not funded from credits and not committed against that key's budget. |
| A5 | With no `DOSSIER_VAULT_KEK` configured, a deposit is refused with a stated reason and nothing is stored. |
| A6 | No read path returns key material: the status route, the budgets route and the admin surface all carry state and timestamps only. |
| A7 | A ciphertext moved between fleets or providers in the database fails to open rather than decrypting to another fleet's key. |
| A8 | Revoking destroys the ciphertext and leaves a distinguishable tombstone — "revoked" never renders as "no key set". |

## 5. Scope

**In:** `packages/contract` (vault vocabulary, disclosure copy, precedence,
reachability, the `key-unreachable` arm), `apps/api` (`VaultModule`, envelope
crypto, memory + Mongo stores, the `held-in-cloud` derivation),
`packages/dossier-kit` (Swift mirror of the vocabulary), `apps/web` (`/budgets`
vault section and disclosure), `design/mocks/html/dossier-web-mock.html` plus its
`INDEX.md` note, `apps/ios` and `apps/macos` key-state label corrections.

**Out, and filed rather than dropped:**

| Deferred | Why |
|---|---|
| The macOS deposit flow | The Mac holding plaintext and posting it is its own disclosure surface and the macOS mock does not carry one. A mock precedes the build here, by owner instruction. |
| The cloud executor that calls `release` | No cloud execution exists in this repo. `DOS-run-host` owns the local host; its cloud sibling is unfiled. |
| A real KMS behind `VaultKeyringPort` | The port is the seam; an AWS/GCP KMS binding needs an account decision nobody has taken. |
| KEK rotation | `kekId` travels with every wrapped DEK so a rotation is a re-wrap rather than a re-encrypt, but the rotation job itself needs an operational story. |
| Per-release audit trail with history | `lastReleasedAt` / `releaseCount` answers "was it used and when". A full history is a store `DOS-admin` should own. |

## 6. Assumptions

1. The fleet is the vault's scope, matching every other authorisation boundary
   in `apps/api`. A vault entry belongs to a fleet, not to a device.
2. The device pairing credential authenticates every vault route. No new
   credential type.
3. `apps/web`'s `/budgets` reaches the API through the existing BFF routes under
   `apps/web/app/api/`, unchanged in shape.
4. No new dependency. The envelope crypto is `node:crypto`, which
   `sync-crypto.ts` already establishes as the intersection this repo builds on.

## 7. Risks

- **Two siblings are live** (`DOS-push-transport`, `DOS-run-persistence`). Shared
  surfaces to expect: `apps/api/src/app.module.ts`,
  `apps/api/src/persistence/persistence.module.ts`,
  `packages/contract/src/index.ts`, `docs/features-to-triage/LEDGER.md`. Every
  edit here is append-only and small.
- **Adding a union arm ripples.** `fundingRefusalSchema` has consumers in
  `apps/api`, `apps/web`, `packages/app-mcp` and the Swift mirror. The
  exhaustiveness defaults turn that into compile errors, which is the point.
- **Changing `fundingFor` changes a merged, fixture-pinned rule.** The fixtures
  in `credits.fixtures.json` encode the old answer for one case. Updating a
  fixture to match new code is normally how a test is faked; here the fixture
  encodes a decision the spec is deliberately reversing, and the change is
  called out in the commit rather than folded in.

## 8. Progress

**Status: In review.** Eight slices, each committed green.

### What each acceptance criterion is actually backed by

| # | Verified by |
|---|---|
| A1 | `vault.service.spec.ts` "produces a held key, and that is the only thing that does"; `vault.test.ts` proves `setProviderKeyRequestSchema` still refuses `held-in-cloud` and that `depositKeyRequestSchema` refuses a stale or absent disclosure version. Three layers enforce the version — the web route's Zod literal, the API DTO's `Equals`, and the contract schema. |
| A2 | `keyLocationLabel` gives both states a sentence naming who can read the key; asserted in `vault.test.ts`, in the rendered band (`key-storage.render.test.tsx`), and pinned to the Swift mirror's own strings by `KeyStorageParityTests.testLocationLabelsMatchTheContract` — read out of the contract's switch rather than restated. |
| A3 | `budgets.service.spec.ts` "refuses again once it is revoked — A3, end to end" drives deposit → run allowed → revoke → run refused with `reason: 'revoked'`, through the real stores. `vault.service.spec.ts` proves `release` refuses a revoked key distinctly from an absent one. |
| A4 | `credits.fixtures.json` gained rows for `held-locally` and `synced` on a cloud run, both refused; `credits.test.ts` asserts no credit refusal appears beside them. |
| A5 | `vault.service.spec.ts` "refuses the deposit and stores nothing", with a NEGATIVE CONTROL proving a configured deployment accepts — without which every case in that block would pass against a service that refused unconditionally. |
| A6 | Asserted on the value, not only the type: `JSON.stringify(status)` contains neither the key nor its prefix, and the same on the persisted document. `toEntry` is written as an explicit mapper so a new `VaultDoc` field is a compile error rather than a silent ship. |
| A7 | Six cases in `vault.crypto.spec.ts` — another fleet's row, another provider, a rewritten `kekId`, a different data key, a tampered box, a bumped version — with a NEGATIVE CONTROL first. |
| A8 | `vault.service.spec.ts` "never renders as 'no key set'", and the rendered band asserts `Revoked 9 Aug` with its own action. |

### Six things found by building it

1. **A defect in a merged, fixture-pinned rule.** `fundingFor('held-locally', 'cloud', true)` returned `'key'`, asserted as intended, in five fixture rows. A cloud run naming a Keychain key was cleared and committed against that key's budget for money a sandbox cannot spend. Nothing had burned only because there is no cloud executor.
2. **The Swift mirror was wrong in the other direction.** `Funding.source` took no `execution` and answered `.credits` for an absent key on a **local** run by an entitled account — our money, for a job on the user's own Mac. The cross-language table did not catch it because `CreditsTests`'s fixture struct did not decode `execution` at all, so the Swift side could not see the column that decides the answer.
3. **The API would not have booted.** `VAULT_KEYRING` was registered with `useClass` under a comment asserting that was safe because Nest does not resolve an `Object` paramtype. It does. `UnknownDependenciesException` at startup — the identical failure `persistence.module.ts` already records about two webhook verifiers, ten lines above. Nothing in `pnpm gate` instantiates a module, so `apps/api` now has one test that builds the real application, added by the change that added providers to it.
4. **A default parameter swallowed an explicit `undefined`.** `harness(undefined)` returned the *configured* keyring, so the whole "no KEK" block asserted the opposite of what it claimed. Fixed in the test and in `EnvVaultKeyring`'s own signature, where the same trap made a test depend on whether the machine happened to have the variable set.
5. **`keyLocationLabel('held-in-cloud')` was "in the cloud".** Shipped copy, and the exact sentence that lets somebody who has read the sync disclosure conclude the two states share a privacy posture.
6. **A declared-with-no-producer of my own, caught in review.** `VaultOpenResult` briefly carried a `wrong-context` reason nothing could return — GCM verifies one tag and reports one failure. Removed rather than left, since it is the shape of defect this whole item exists to close.

### Deferred, and why

| Child | Reason |
|---|---|
| The macOS deposit flow | The Mac holding plaintext and posting it is its own disclosure surface, and the macOS mock does not carry one. A mock precedes the build here, by owner instruction. |
| The cloud executor that calls `release` | No cloud execution exists in this repo. `DOS-run-host` owns the local host; its cloud sibling is unfiled. |
| A real KMS behind `VaultKeyringPort` | The port is the seam; a binding needs an account decision nobody has taken. |
| KEK rotation | `kekId` travels with every wrapped data key so a rotation is a re-wrap rather than a re-encrypt, but the job itself needs an operational story. |
| A per-release audit history | `lastReleasedAt` / `releaseCount` answers "was it used and when". A full history is a store `DOS-admin` should own. |

### What could not be verified here

- **`release` has no production caller.** It is tested and it is not called by anything that runs. Recorded rather than hidden: shipping the vault without it would make "we can read this key" a claim about the future, and shipping it with no caller is the same shape as the `held-in-cloud` this item fixed. The lesser fault, taken knowingly.
- **No end-to-end run against a real server.** `apps/api` has no deployment. Every layer is tested; the wire between the web app and the API has never carried a byte.
- **No key has ever been held under a real KEK in a real deployment.** `DOSSIER_VAULT_KEK` is unset everywhere in this repo, so the shipped default posture is "refuses every deposit and says so".
- **`pnpm swift:gate` is RED at the integration branch and this branch does not change that.** `RunSpawnAcceptanceTests.testStoppingARunKillsALiveChildAndDoesNotBlameTheJob` fails; reproduced on a clean detached checkout of `ce172f1`, and this branch's diff touches no file under `apps/macos`. See the fleet report.
