# DOS-retention-sweepers — two stores that only ever grow

**Surface:** api + web · **Priority: P1** · Deferred by
`DOS-delivery-observability` (§11.4) and `DOS-reports` (deferred 4).

## The ask

Two stores in this product have a write path and no reclaim path.

1. **The notice outbox has no retention policy at all.** Rows are never pruned —
   sent, buried and dead alike. `DOS-delivery-observability` built the admin view
   that answers *"what is dying now"* and recorded that *"was it worse last
   Tuesday"* needs retention and a rollup, and that **the outbox has no retention
   policy at all**. A durable outbox that never forgets is a table that grows for
   the life of the product.

2. **Expired report blobs are never reclaimed.** `DOS-reports` enforces expiry at
   **read time**, which makes the retention rule correct even if no sweeper ever
   runs — an expired report cannot be read. But the bytes stay in Blob storage and
   accrue cost for ever. The spec named this exactly: *"expired blobs are never
   reclaimed and will accrue storage cost."*

These are one item because they are one discipline and one failure mode, not
because they share code — they do not.

## What "done" looks like

- Read-time expiry stays authoritative. A sweeper is a **cost** mechanism, never
  the thing that makes retention correct; if deleting the sweeper changes whether
  an expired report is readable, the design is wrong.
- A sweep that dies halfway leaves a consistent store. Deleting a blob before its
  record, or a record before its blob, are different failure modes — pick one and
  say which orphan is the survivable one.
- The outbox keeps enough history for the admin view to stay useful. A retention
  window that erases yesterday makes `DOS-delivery-observability`'s view answer a
  narrower question than it does today.
- Nothing here can fail a run, a notice or a report read. Every adapter in
  `DOS-delivery-observability` swallows; this one does too.
- `DR-0001`'s retention period is **Provisional** and is the owner's. Do not
  harden 180 days into a sweeper — read the decision record.

## Read first

`spec-DOS-delivery-observability.md` §11.4 · `spec-DOS-reports.md` deferred 4 ·
`docs/decisions/DR-0001` · `apps/api/src/push/notice.outbox.ts` ·
`apps/web/lib/reports/availability.ts`.
