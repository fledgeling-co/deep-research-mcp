# DOS-run-persistence — cloud runs that survive a restart

**Surface:** api
**Pipeline:** web-pipeline
**Priority:** P1
**Source:** deferred by DOS-run-lifecycle (`persistence.module.ts` says so in-file)

## What

Back the API's run, question and notifier stores with Mongo rather than memory,
so a cloud run survives a process restart.

## Why

`apps/api` currently keeps runs in memory. A restart loses every in-flight cloud
run, which is the same "reported complete, work gone" failure the recovery engine
exists to prevent — just moved one layer out. The memory stores carry the
guarantees and are genuinely idempotent; what is missing is the durable adapter
behind them.

## Acceptance sketch

- A run in flight survives an API restart and resumes rather than vanishing.
- The Mongo store passes the same suite the memory store does, run against a real
  MongoDB rather than typechecked only.
- Spend commitment ordering is preserved: committed before the dispatch it
  authorises, so a crash over-counts rather than under-counts.

## Open questions

- Whether questions and notifications need the same durability or can be rebuilt
  from run state.
