# DOS-mac-pairing-redeem — the Mac redeems its own code

**Surface:** macos + design · **Priority: P0** · Deferred by `DOS-macos-credential`
(§8, first row). **Unblocks five items.**

## The ask

`DOS-macos-credential` shipped a credential store on the Mac — built, tested,
merged — and nothing can put a credential in it. The cause is in `apps/api`:
`POST /v1/pairing/codes` creates a fleet for an unauthenticated issuer and
returns **no credential**; only `POST /v1/pairing/redeem` mints one, and it mints
it to the *redeeming* device. The macOS mock draws the Mac only as an issuer, so
a Mac that creates a fleet cannot authenticate to it.

**The owner decided this on 12 August 2026: the first Mac redeems its own code.**
No API change. `redeem` already mints to a redeemer and that stays the only route
a credential is ever minted on — the rejected alternative had `codes` return a
credential to an unauthenticated caller, which buys one saved step with a weaker
posture.

## What "done" looks like

- The Mac issues a code and then redeems it, in one flow, and writes the returned
  credential through the store `DOS-macos-credential` built. No new store.
- **The mock's single pairing frame becomes two**, and the mock changes first —
  design precedes code by owner instruction, and a frame nobody drew is a screen
  nobody reviewed. The second frame is the Mac's own redemption, not the phone's.
- `POST /v1/pairing/codes` and `POST /v1/pairing/redeem` are unchanged. A diff
  touching either is a signal the decision was re-litigated in code.
- The credential is never logged, never printed in a diagnostic, and never
  rendered. `DOS-app-mcp`'s ten failure paths are the precedent to copy.
- A Mac that already holds a credential does not silently mint a second one.
  Decide and state what re-pairing does to the old fleet.

## Read first

`spec-DOS-macos-credential.md` §1.1 and §8 · `spec-DOS-pairing.md` §7 ·
`docs/goals/goal-dossier-round6.md` "Open questions" 1, which records both
options and the argument between them · `design/mocks/html/dossier-pairing-mock.html`.
