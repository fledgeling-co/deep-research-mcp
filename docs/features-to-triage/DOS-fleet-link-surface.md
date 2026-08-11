# DOS-fleet-link-surface — who holds this fleet, and who held it before

**Surface:** web + admin · **Priority: P2** · Deferred by
`DOS-fleet-account-link` (§13, third bullet) and `DOS-fleet-unlink` (§13, second
bullet). *"Probably one item"* — `DOS-fleet-unlink` said so itself.

## The ask

Two halves of one question, each deferred by the item that found it.

1. **`linkedAt` is recorded and rendered nowhere.** The row knows when a fleet was
   first attached to an account. A support engineer answering *"who had this
   first"* currently reads the database.
2. **A released fleet leaves no trace on any surface.** `DOS-admin-fleet-detach`
   made the constraint a shape rather than a rule — `FleetTenancy.releasedAt` is
   non-nullable, so no open row exists for a query to mistake for "who holds this
   now" — which means the tenancy record *does* exist. Nothing reads it.

So the data is there and the answer is not. That is the cheap kind of gap.

## What "done" looks like

- The link surface shows when the current holder took it, and the admin console
  shows the tenancy history behind it. Two audiences, one store.
- **A released fleet's history is not a claim about who holds it now.** That
  distinction is the whole reason `releasedAt` is non-nullable; a surface that
  renders a released row beside a live one without saying which is which
  re-creates the takeover ambiguity the shape was chosen to prevent.
- Unstamped rows are reported as unstamped. `DOS-admin-fleet-detach` rejected
  backfilling `adoptedAt` both ways with an argument — to a timestamp re-creates
  the takeover route, to null destroys the evidence a row was undecided — and
  reports the count instead. This surface renders that honestly rather than
  showing a blank cell that reads as "never".
- The user-facing half stays support-mediated. `FLEET_LINK_SUPPORT_NOTE` promises
  support can detach; this does not turn that into a self-service button.

## Read first

`spec-DOS-fleet-account-link.md` §13 · `spec-DOS-fleet-unlink.md` §5, §13 ·
`spec-DOS-admin-fleet-detach.md` for the `FleetTenancy` shape and the rejected
backfills · `apps/api/src/persistence/fleet-link.stores.contract.ts`.
