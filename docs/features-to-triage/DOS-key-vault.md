# DOS-key-vault — the producer `held-in-cloud` never had

**Surface:** api
**Pipeline:** web-pipeline
**Priority:** P1
**Source:** deferred by DOS-cloud-sync and DOS-keys-budgets

## What

The server-side key vault that lets a cloud run execute with the user's own
provider key. `keyStorageState` carries `held-in-cloud` on the wire with **no
producer** — nothing can currently put a key into that state.

## Why

Cloud execution with your own keys is a stated part of the product: the web app
runs research in Vercel Sandbox "with the user's supplied API keys". Today the
only cloud path is credits, which spend our accounts. Until this exists, a
subscriber who wants to use their own key in the cloud cannot.

`DOS-cloud-sync` deliberately did not build it: sync seals keys so the *server
cannot open them*, which is the correct posture for sync and the exact opposite
of what execution needs. That tension is the design problem here, not an
oversight.

## Acceptance sketch

- A key can reach `held-in-cloud` only through an explicit, disclosed action —
  never as a side effect of turning sync on.
- The UI distinguishes "synced, sealed, we cannot read it" from "held for cloud
  execution, we can" — they are different facts about where money can be spent
  from, and the token already models them separately.
- A cloud run using a held key is refused when the key is revoked.

## Open questions

- Whether the vault is envelope-encrypted per account with a KMS, and what the
  break-glass story is.
- Whether holding a key for execution is compatible with the privacy claim the
  sync design makes. If not, say so in the product rather than in a comment.
