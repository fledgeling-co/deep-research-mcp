# DOS-admin-fleet-detach — the detach a user cannot do for themselves

**Surface:** admin · api · **Priority: P2** · Deferred by `DOS-fleet-unlink`
(§5, §6, §11).

## The ask

`DOS-fleet-unlink` gave the holder a way out of `owned-elsewhere`. It could not
help the case the feature exists for: **the holder is unreachable.** An account
that is gone, an inherited Mac, a former colleague's login. The fleet stays
attached and nobody alive can release it.

Three related pieces, all named by that spec:

1. **A forced detach, from the admin console, with an audit row.** `DOS-admin`
   already carries the audit vocabulary; this is a new action inside it.
2. **A tenancy history.** Nothing records that a fleet was once held by another
   account, so a support conversation has no evidence to work from.
3. **A backfill decision for pre-`adoptedAt` rows.** Release inverts adoption by
   reading `adoptedAt`; rows written before that field existed have none, so
   release leaves them behind. Decide what happens to them — the honest options
   are backfill, leave and document, or refuse with a stated reason.

## What "done" looks like

- Forced detach is an admin action with a reason recorded, never a silent one.
  It is the only path that overrides the holder, so the audit row is the feature.
- The user-facing release path is untouched. Two writers to one link row is the
  mistake `DOS-fleet-account-link` removed; an admin action must go through the
  same writer with a different authorisation, not around it.
- The tenancy history answers "who held this before" without becoming a second
  source of truth about who holds it now.
- The backfill decision is argued in the spec, not chosen in code.

## Read first

`spec-DOS-fleet-unlink.md` §5, §6 and §11 — its not-verified list names the
backfill directly — `spec-DOS-admin.md` for the audit vocabulary, and
`apps/api/src/billing/billing.service.ts` around `releaseFleetRecords`.
