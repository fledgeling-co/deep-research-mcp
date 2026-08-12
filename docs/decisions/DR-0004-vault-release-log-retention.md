# DR-0004 — how long the vault release log is kept

**Status:** Provisional — awaiting the product owner
**Owner:** the product owner. The decision below is a stand-in for a product
call, in the same way `DR-0001`'s 180 days and `DR-0003`'s two windows are, and
for the same reason.
**Date:** 12 August 2026
**Raised by:** `DOS-vault-history`
**Governs:** the `vault_release_log` collection · `VaultReleaseLogStore`

## Decision

**A vault release row is kept indefinitely. Nothing deletes one.**

There is no retention window, no sweeper, and no TTL index. The store's port has
`append` and `forKey` and no third method.

## Why

A release row records that something read — or tried to read — a provider API
key. The store exists to answer a question asked *after* an incident nobody has
noticed yet: what read this key, when did it start, and is it still happening.

The window that matters for that question is exactly the one that cannot be
picked in advance. A key compromised in March and noticed in September is the
ordinary case, not the pathological one, and any window short enough to be worth
configuring is short enough to have already deleted the row that mattered.

So the default runs the other way from a content store's. **Deleting evidence on
a timer is the thing an append-only log exists to prevent**, and a retention
window here would be a delete path installed in the database where the port
deliberately has none — invisible to every test that asserts the log cannot be
edited.

### Why `DR-0001` is not inherited

`DR-0001`'s 180 days governs an anonymous **report**: somebody's content, held
by us, where holding longer *is* the harm and deleting is the privacy-preserving
direction. This log is the opposite kind of record — machine actions on a
machine credential, carrying no key material, no report text, no prose and no
personal data beyond a tenant id the admin surface never returns. Applying a
content-privacy window to a security log would take the one number in the repo
whose direction is "delete sooner is safer" and apply it where deleting sooner is
the risk.

`DR-0003` is the reason to check rather than inherit. It found `DR-0001`'s
Reversal-cost section contradicted by the code: `anonymousRetentionDays()` has
one production caller, `publishReport`, which stamps each report's own
`expiresAt` at publication — so changing the number reaches reports published
afterwards and no others, not "already-published reports too, in both
directions". A record can be wrong about its own mechanism, which is why this one
cites `DR-0001` for nothing.

## Reversal cost

**Reversing this is adding code, not changing a value.** That asymmetry is
deliberate and is the point of the record.

Introducing a window would need: a delete or TTL path on
`VaultReleaseLogStore` (which today has none, asserted by tests), a sweeper or a
TTL index, and an argument about what the deleted rows were going to be evidence
*of*. None of that is expensive; all of it should be visible, which is what an
absent method makes it.

The cost of *not* reversing it is unbounded growth of one collection. Bounded in
practice by how often a cloud executor reads a key — and there is no cloud
executor yet, so the collection is empty in every deployment that exists today.
One row is roughly 200 bytes; a fleet running a hundred cloud runs a day for a
year is about 7 MB.

## Alternatives considered

| Alternative | What it would change |
|---|---|
| `DR-0001`'s 180 days | The number would be inherited rather than chosen, from a record governing a different kind of data in the opposite direction. Rejected on that alone. |
| `DR-0003`'s 30 days | Governs settled push notices — an operational queue whose rows stop being interesting once delivered. A release row does not stop being interesting; that is its whole function. |
| A long window (e.g. 7 years) with a sweeper | Defensible, and the likeliest outcome if the owner wants one — it bounds growth without deleting anything a live investigation would want. Not built, because it needs a delete path whose absence is currently an asserted property, and the number is the owner's. |
| Keep, but redact `runId` and `fleetId` after N days | Preserves the shape of the evidence while ageing out the identifiers. Genuinely attractive, and genuinely a rewrite of an append-only row — which is the one operation this store is built not to have. Would need its own record. |

## What the owner is actually being asked

Whether an unbounded security log is acceptable, or whether it should have a
long window with a sweeper. **Nothing blocks on the answer.** The mechanism ships
either way; what this record does is stop "nobody chose" from looking like
"somebody chose to keep it for ever".
