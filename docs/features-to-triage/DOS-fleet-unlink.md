# DOS-fleet-unlink — a route out of `owned-elsewhere`

**Surface:** api · web · **Priority: P1** · Deferred by `DOS-fleet-account-link`.

## The ask

`DOS-fleet-account-link` made linking a claim: first writer wins, and a second
account asking for a held fleet is refused as `owned-elsewhere`. That fixed a real
theft — before it, whoever pressed second took the fleet, and the payer kept
paying for cloud their own machines no longer reached.

The fix is correct and it leaves a person stuck. `owned-elsewhere` is now stated
honestly on the claim screen and there is **no action behind it**. A wrong attach,
a shared machine, an inherited Mac, a typo'd account at setup — none has a route
out, and the state is permanent from the user's side.

## What "done" looks like

- The incumbent can release a fleet they hold. The claimant cannot take one.
  That asymmetry is the whole security property and must survive.
- Releasing is deliberate and legible: it says what stops working, because the
  fleet's cloud access goes with it.
- What happens to records adopted at link time is decided and stated. Adoption
  moved entitlement rows; release has to say whether they move back, stay, or
  are refused while any exist. Do not guess — argue it in the spec.
- `linkedAt` semantics stay coherent: it records when the fleet was FIRST
  attached, and a release-then-relink is a new attachment, not a restored one.
- A support path for the case the user cannot resolve themselves — the account
  is gone, the person has no access to it. `DOS-admin` is the natural owner of
  that half; decide whether it belongs here or there, and say which.

## The trap

Do not implement release as "link, but overwrite". That is the exact
unconditional `$set` this feature's parent removed, reintroduced behind a
friendlier name. Release must be its own operation, authorised by the holder.

## Read first

`spec-DOS-fleet-account-link.md` (all of it — §11–13 carry the verification
record and the reasoning), `apps/api/src/billing/ports.ts` around
`FleetLinkStore.link`, and `packages/contract/src/entitlement.ts` for
`linkStateFrom` and the outcome union.
