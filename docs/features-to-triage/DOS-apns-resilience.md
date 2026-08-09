# DOS-apns-resilience — a push that survives a bad minute

**Surface:** api · **Priority: P2** · Deferred by `DOS-push-transport` (§9.3,
§9.4).

## The ask

`DOS-push-transport`'s APNs client sends once. A transient failure — APNs
returning 503, a connection reset, a timeout — loses the notification, and the
paths that matter most are exactly the ones a person is waiting on: a clarifying
question, a finished report, a breached budget.

Two pieces, both named by the parent spec:

1. **Retry with backoff for transient failures.** The parent deferred this
   explicitly onto `DOS-run-persistence`, which has since landed — the durable
   store a retry needs now exists.
2. **`apns-collapse-id` tuning for high-frequency progress.** A run reporting
   progress at the route's ceiling will queue notifications the user does not
   need; collapsing them is what the header is for.

## What "done" looks like

- Transient and permanent failures are distinguished, and only the first is
  retried. A `BadDeviceToken` retried with backoff is a bug that looks like
  resilience — the existing revoke bookkeeping already handles that case.
- Backoff is bounded, and a dead notice is declared dead rather than retried
  forever.
- Collapse ids group what a person would want collapsed — successive progress on
  one run — and never collapse two distinct events into one.
- This composes with `DOS-notice-durability` if that has landed; if it has not,
  say clearly which half this owns so the two do not build two retry loops.

## Read first

`spec-DOS-push-transport.md` §9, `apps/api/src/push/`, and Apple's documented
APNs status codes for what is genuinely transient.
