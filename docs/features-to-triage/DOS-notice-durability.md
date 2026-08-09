# DOS-notice-durability — a notice that survives the process

**Surface:** api · **Priority: P1** · Created by the `DOS-push-transport` ∩
`DOS-run-persistence` merge, 9 August 2026.

## The ask

Two features built the two halves of one thing and neither half is now complete.

`DOS-run-persistence` wrote `MongoRunNotifier`: it **recorded** a notice durably,
so a drain could find one that was owed after a restart. Its comment says why —
"a notice is an event rather than something recoverable from run state, so the
intent is written down where a drain can find it instead of being lost with the
process".

`DOS-push-transport` then built the real transport, `ApnsRunNotifier`, and moved
`RUN_NOTIFIER` to `PushModule`. That one **sends** and does not record.

At the merge only one binding could win, and the transport did — a notifier that
records but never delivers is worse than one that delivers but forgets. So today
a notice is sent on a best-effort basis and a delivery that fails while the
process dies is simply gone. Compose the two.

## Why it was not done in the merge

Deliberately. A store-and-forward notifier is a design decision — what is retried,
how often, what makes a notice dead, whether the drain is a timer or a queue — and
a merge commit is the wrong place to make one. That reasoning is recorded in
`apps/api/src/persistence/persistence.module.ts` where the bindings used to be.

## What "done" looks like

- One binding for `RUN_NOTIFIER`, not two. `PushModule`'s warning is right: two
  `useClass` bindings for one token build two instances and two APNs sessions.
- Record, then send, then mark. A notice whose send fails stays findable.
- A drain that a restart can pick up, with a stated policy for what counts as
  dead — a notice retried forever is a different bug.
- The in-memory configuration keeps the property that made
  `RecordingRunNotifier` useful: "the question reached the origin device" must
  stay assertable in a test without a network.
- `DELETE /v1/devices/me/push-token`'s existing revoke bookkeeping is respected —
  a notice owed to a device that has since revoked its token is dead, not retried.

## Read first

`spec-DOS-run-persistence.md`, `spec-DOS-push-transport.md` §6,
`apps/api/src/push/push.module.ts`, and the comment block in
`persistence.module.ts` that records the merge decision.
