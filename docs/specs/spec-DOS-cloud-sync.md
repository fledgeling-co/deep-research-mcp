# spec-DOS-cloud-sync — settings sync and account claiming

**Status:** In progress
**Brief:** `docs/features-to-triage/DOS-cloud-sync.md`
**Surface:** macos · web · api · contract · dossier-kit
**Plan:** `docs/plans/plan-DOS-cloud-sync.md`
**Branch:** `feature/DOS-cloud-sync`

---

## 1. What this is, in one paragraph

An opt-in toggle on the Mac. Off — the default, and the state a stranger is in —
this Mac sends nothing to an account. On, the Mac's configuration and its
provider keys are replicated through the user's account so a second Mac, an
iPhone or an iPad sees them. Keys are the most sensitive thing in this product,
so the toggle is a decision the user makes and the sheet that precedes it states
exactly what will be uploaded before anything is. Separately: a user who has
been running anonymously can create an account and claim the reports already
stored against their device id, and those reports stay readable at the URLs
already shared.

## 2. What the fleet already built, and what this must not re-derive

The last three waves left this feature four seams to plug and no vocabulary to
invent. Naming them explicitly, because two device models and two `RunTier`
definitions have already cost this fleet a merge each.

| Seam | Where | What it says |
|---|---|---|
| `keyStorageStateSchema` | `packages/contract/src/budget.ts:688` | `absent \| held-locally \| held-in-cloud`. The third case is declared **with no producer**, deferred by `DOS-keys-budgets` as "a KEK, a rotation story and a compromise-recovery story". |
| `claimDeviceReports` | `apps/web/lib/reports/store.ts` | Moves a device's reports to an account and clears their expiry. Its doc comment ends: "`DOS-cloud-sync` owns the `/claim` page; this is the call it makes." |
| `POST /api/reports/claim` | `apps/web/app/api/reports/claim/route.ts` | Built, session + device credential both required. Same comment. |
| `SettingsView` | `apps/macos/Sources/DossierUI/Settings/SettingsView.swift` | Renders the literal placeholder `Cloud sync lands here with DOS-cloud-sync.` |
| `ShellSettings` | `apps/macos/Sources/AppCore/State/ShellSettings.swift` | "cloud sync belongs to `DOS-cloud-sync` … so neither is drawn here." |

So the backend half of claiming exists. This feature owns the page, the
preview that page draws, and the proof that the old URL survives.

**One material fact that shapes everything else: `apps/macos` has no networking
at all.** `grep -rn 'URLSession\|URLRequest' apps/macos packages/dossier-kit`
returns nothing. Provider keys live in the login Keychain under
`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`, whose own comment says "a
provider key must not ride an iCloud Keychain sync to a machine the user did not
put it on." The Mac is, today, an offline application.

This feature therefore introduces the Mac's **first outbound HTTP path**, which
is what makes acceptance A1 provable rather than asserted: with the toggle off
there is not a redacted request, there is no request.

## 3. The decisions

### D1 — Keys sync sealed. The server never holds openable key material.

The brief's second open question, answered: **yes, end-to-end encrypted**, and
the sealing key is derived from a **sync passphrase the user sets when enabling
sync** — never from the account credential, the session, or anything the server
can mint.

The reason is specific to this product rather than general crypto hygiene.
**Sign-in is an emailed one-time code** (`apps/web/lib/auth-server.ts`,
`storeSignInCode` / `consumeSignInCode`). Anyone who controls the mailbox can
obtain a session. If the sealing key were derived from the account, an email
compromise would yield four plaintext provider keys, which are money. A separate
passphrase means that whoever takes the mailbox, the session store or the
database holds ciphertext.

The cost is real and is stated to the user before they commit: **a forgotten
passphrase cannot be recovered and the keys must be entered again.** That is the
correct trade for key material, and the alternative — a server-recoverable
escrow — is the thing the passphrase exists to avoid.

Primitives, and why these ones:

| Choice | Value | Why |
|---|---|---|
| KDF | PBKDF2-HMAC-SHA256, 600,000 iterations | The intersection of `node:crypto` and CryptoKit/CommonCrypto with **no new dependency**. `packages/contract` is imported by four surfaces; adding a native argon2 build to it is a cost every one of them pays. 600k is the OWASP floor for PBKDF2-SHA256. |
| Salt | 32 random bytes, per fleet, stored with the envelope | Public by design; it is not a secret and storing it is what lets a second Mac derive the same key from the same passphrase. |
| AEAD | AES-256-GCM, 96-bit random nonce per write | Both platforms ship it. Authenticated, so a tampered box fails to open rather than decrypting to rubbish. |
| AAD | `version \| kdf \| iterations \| salt` | Without this a hostile server could rewrite `iterations` to `1` and hand the client a box it would cheerfully brute-force. Binding the parameters into the tag makes that downgrade fail the open. |

**Recorded honestly as the weaker choice:** PBKDF2 is memory-hard in no sense and
argon2id would be stronger against GPU attack. It is chosen because the
alternative puts a native dependency in the package that `apps/api`, `apps/web`,
`packages/app-mcp` and the Swift mirror all sit downstream of. A child brief
carries the upgrade.

### D2 — `synced` is a new key state. It is **not** `held-in-cloud`.

`held-in-cloud` was declared for the cloud **execution** path: a key the server
can read, because a Vercel Sandbox has to make the paid call with it. APPS-00
says so plainly — "this is the one place keys leave the user's machine".

A sealed key is the opposite: **the server cannot open it, and cloud execution
cannot use it.** Rendering it as "in the cloud" would tell a user their key is
available to cloud runs when it is not.

So `keyStorageStateSchema` gains a fourth case, `synced`, and `held-in-cloud`
keeps its meaning and its absent producer. The distinction is carried by an
exhaustive switch, so a fifth case cannot be added without every renderer being
made to handle it.

### D3 — The toggle governs egress. Budgets are not copied into a sync blob.

Budgets already have a fleet-scoped server-side home with period arithmetic,
notice latching and a store — `apps/api/src/budgets`. Copying budget values into
a settings envelope would create a second budget table, which is precisely the
failure this fleet has now paid for twice.

The envelope therefore carries what has no other home: **sealed provider keys
and device configuration**. Budgets and device names ride the endpoints that
already exist. What the toggle actually decides is whether this Mac talks to the
account *at all* — which is both simpler to explain and stronger than a
per-category switch, because "off" then has one meaning and one enforcement
point.

### D4 — Conflict resolution: per-field last-write-wins, deterministic tiebreak.

The brief's first open question. **Per field, not per document.** Document-level
LWW loses an unrelated field: two Macs editing different settings a minute apart
would have the later write silently discard the earlier one's unrelated change.

The rule, stated once in `packages/contract` and rendered verbatim in the UI:

> The most recent edit wins, field by field. If two devices edit the same
> setting at the same moment, the one whose device id sorts first wins.

The tiebreak is not decoration. Without it, two writes carrying the same
`updatedAt` converge on whichever arrived first, which differs per replica and
per retry — so the same two edits produce different answers on two Macs. Sorting
on device id makes the merge a pure function of the inputs, which is also what
makes it testable.

For budgets, which do not ride the envelope, the rule is that the **server is
authoritative and the last accepted write wins**. That is also stated, because
A4 asks for a stated rule rather than for a particular one.

### D5 — The disclosure is generated from the thing that does the uploading.

A2 asks that turning sync on states plainly what will be uploaded. A
hand-written paragraph satisfies that on the day it is written and quietly stops
being true the first time someone adds a field to the payload.

So the payload is enumerated as `SYNC_SCOPE` — one entry per uploaded item,
each carrying its own disclosure sentence — and **both** the uploader and the
sheet are driven from that array. A field that is uploaded but not disclosed is
not a review miss; it does not compile.

### D6 — The payload type cannot express a plaintext secret.

`apps/macos`'s design rules are "TYPES that cannot express a violation"
(`MeterStyle` has no red case). The same move applies to the most sensitive
payload in the product.

- `SealedSecret` is constructible only by `seal(...)`. It holds ciphertext,
  nonce, salt and parameters. It has no plaintext field.
- `SyncEnvelope`'s key map is `Record<ProviderId, SealedSecret>`. There is no
  overload, no `string` branch and no optional escape hatch.
- `SyncGate` is the only function in the feature that hands bytes to a
  transport, and it runs a final scan: for every key present in the Keychain,
  the serialised body must not contain its plaintext.

The scan exists because the type system stops at the module boundary and a
future `JSON.stringify` of the wrong object does not. It is the belt to D6's
braces, and it is **negatively controlled**: a test hands the gate a body that
does contain a key and asserts it refuses. A scanner nobody has seen fail is not
a check — the fleet learned this from a contrast filter that excluded by name
the one pair it should have failed on, and hid a real 3.95:1 defect through two
sweeps.

## 4. Acceptance criteria

| # | From the brief | How it is verified |
|---|---|---|
| A1 | With sync off, no key material appears in any network request. | Spy transport driven through the whole macOS sync engine with the toggle off: **zero** requests recorded. With it on: every body scanned against every stored plaintext. Plus the negative control — a deliberately leaky body is refused. |
| A2 | Turning sync on states plainly what will be uploaded, before it uploads. | The sheet is built from `SYNC_SCOPE`; a test asserts every scope entry appears in the sheet and that the engine performs no upload until the sheet is confirmed. |
| A3 | A claimed report set moves to the account and remains readable at its old URL. | Integration test: publish anonymously, capture the slug, claim, assert the row's `userId` is set, `expiresAt` is null, **the slug is unchanged**, and `loadReportForPage` still returns it as readable. |
| A4 | Two Macs editing the same budget converge on one value with a stated rule. | `mergeSyncState` is a pure function tested for commutativity, idempotence and the device-id tiebreak; the sentence is a contract constant rendered in the UI. Budgets: server-authoritative last write, tested through the existing budgets service. |

Additional criteria this spec adds, because the brief implies them:

| # | Criterion |
|---|---|
| A5 | Off is the default. A user who never opens Settings never syncs. |
| A6 | Turning sync **off** stops future egress and says what happens to what was already uploaded, rather than leaving it ambiguous. |
| A7 | The server can store a sealed key and can never render, log or return its plaintext — there is no field on the stored document that could hold one. |
| A8 | A tampered or downgraded envelope fails to open rather than opening to garbage. |
| A9 | The `/claim` preview counts only reports that are actually claimable. "Claim all 14" that claims 9 is a lie in the button. |

## 5. Scope

**In:**

- `packages/contract` — sync vocabulary, `SYNC_SCOPE`, `SealedSecret`, seal/open,
  `mergeSyncState`, the conflict-rule constant, `synced` key state, fixtures.
- `packages/dossier-kit` — the Swift mirror, opening the fixture the TypeScript
  side sealed.
- `apps/api` — `SyncModule`: read and write the fleet's settings envelope,
  device-authenticated, storing opaque boxes.
- `apps/macos` — the Settings row, the disclosure sheet, the passphrase, the
  egress gate, the sync engine.
- `apps/web` — the `/claim` page and its claimable preview.
- `design/mocks/html/dossier-macos-mock.html` — the disclosure sheet and the
  row's off/error states, which the mock does not currently carry.

**Out, and filed rather than dropped:**

| Deferred | Why |
|---|---|
| iOS / iPadOS reading synced settings | `DOS-ios-shell` is already filed and owns the phone's networking. |
| Passphrase change and re-wrap | A rotation needs every device to re-derive; a one-device rotation silently locks the others out. Real design, own brief. |
| argon2id upgrade | Native dependency in a package four surfaces import. |
| Server-side key vault for cloud **execution** | `held-in-cloud`'s original meaning; belongs with the cloud run path, not here (D2). |
| Sync of run history / reports | Reports already replicate through their own store. |

## 6. Assumptions

1. The account is `apps/web`'s existing session (`getSession`, `userId`).
   `DOS-auth-billing` is in flight and owns account identity; this feature
   consumes `userId` as an opaque string and defines no account vocabulary of
   its own. **Merge note for the orchestrator: expect the account seam here to
   be the same class of arbitration the device model was.**
2. The Mac authenticates to `apps/api` with the pairing credential
   `DOS-pairing` already mints; no new credential type.
3. The fleet is the sync scope, matching every other authorisation boundary in
   `apps/api`. A settings envelope belongs to a fleet, not to a device.
4. `apps/macos` remains offline when the toggle is off; this feature adds no
   other egress.
5. The disclosure sheet is Dossier content, not OS chrome, so it takes Dossier's
   type per DESIGN.md §10.

## 7. Risks

- **A sibling is live.** `DOS-auth-billing` created its worktree at 01:36 and
  will touch `apps/api/src/app.module.ts` and probably `packages/contract`.
  A module-registration conflict is expected, not a surprise.
- **Cross-language crypto is the hardest thing here.** Two AEAD implementations
  that disagree by a byte produce a Mac that cannot open what the web sealed.
  Mitigated by pinning both to one fixture file, the pattern
  `budget.fixtures.json` already established across this language boundary.
- **Adding an enum case ripples.** `keyStorageStateSchema` has consumers in
  `app-mcp/render.ts`, `apps/web/app/budgets/budget-cards.ts` and the api DTO.
  `render.ts` currently uses an `else` that would label `synced` as "in the
  cloud" — the exact mislabel D2 exists to prevent.

## 8. Progress

_Appended as slices land._
