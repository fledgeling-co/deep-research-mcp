# DOS-delivery-observability — nobody is told when a notification dies

**Surface:** api · **Priority: P1** · Deferred by `DOS-notice-durability` (1, 2)
and `DOS-apns-resilience` (1, 2).

## The ask

Two features made delivery durable and resilient. Neither made it **visible**,
and each said so:

- **A dead notice is recorded and announced to nobody.** `deadAt`/`deadReason`
  are written; nothing reads them. A notice that exhausted its retries is
  indistinguishable, operationally, from one that was never owed.
- **A `rejected` push is logged and nobody is told.** Same shape.
- **Budget notices and Live Activity updates still have no outbox.** They get the
  retry-aware client but not the store-and-forward the run notices got, so those
  two paths still lose a delivery when the process dies — the exact gap
  `DOS-notice-durability` closed for its own path.

## What "done" looks like

- One outbox, not three. `DurableRunNotifier` already shows the shape; extend it
  to the two remaining producers rather than writing a second mechanism.
- Dead deliveries are surfaceable — a count, an admin view, or a log a human
  actually reads. Decide which and say why; "recorded" is what we already have.
- Distinguish *dead because the device revoked its token* (expected, quiet) from
  *dead because APNs kept failing* (worth someone's attention). The revoke rule
  is already in the contract.
- The drain stays per-instance unless you argue for leader election; if you do
  argue for it, that is its own item, not a smuggled one.

## Read first

`spec-DOS-notice-durability.md` (its deferred list is this brief's spine),
`spec-DOS-apns-resilience.md`, `apps/api/src/push/`.
