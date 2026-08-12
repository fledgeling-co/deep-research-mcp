# DOS-admin-build-error — a build that prints an error and succeeds

**Surface:** admin · **Priority: P2** · Observed by `DOS-mac-networking` while
building something else, and confirmed independently against two separate gate
logs.

## The ask

`admin:build` prints this, and then turbo counts the task as **successful**:

```
admin:build: Ecmascript file had an error
admin:build: Import traces:
admin:build:   #1 [App Route]:
admin:build:     ./apps/admin/lib/auth-admin.ts
admin:build:     ./apps/admin/app/api/admin-auth/verify/route.ts
```

Every round-7 gate has carried it — 24/24, `Cached: 0 cached`, exit 0, with that
text in the output. `lib/auth-admin.ts` imports `node:crypto` and is pulled into
an Edge-runtime bundle; `DOS-e2e-hardening` named the same file's Edge warning
and declined to fix it as out of scope.

## Why it is worth an item rather than a shrug

This repo has documented **three gates that lie** — turbo replaying cache while
reporting 16/16, `swift test` printing a green zero beside the real counts, and a
wrapper command masking a gate's exit status. Each was found late and each cost
real time.

A build that emits `error` on stdout and exits 0 is the same shape, one stage
earlier. Right now it is benign. What makes it worth closing is that **it trains
the reader** — once a gate's output normally contains the word `error`, nobody
greps for `error` again, and the next one is invisible.

## What "done" looks like

- The cause is named precisely: which import, which runtime boundary, and whether
  the emitted bundle is actually wrong or merely warned about. `node:crypto` in an
  Edge bundle is the hypothesis, not the finding.
- Either the error stops being printed, or `apps/admin` is configured so the route
  runs on the Node runtime and the import is legitimate. **Do not silence it by
  filtering the output** — that is the same trade as raising a timeout to green a
  gate.
- If it turns out the build genuinely should fail, say so plainly. A build that
  *ought* to be red and is green is a much larger finding than a noisy log, and it
  would mean `apps/admin` has been shipping an unverified bundle all round.
- One assertion that the string is gone, so it cannot return unnoticed.

## Read first

`apps/admin/lib/auth-admin.ts` · `apps/admin/instrumentation.ts` ·
`spec-DOS-e2e-hardening.md`'s deferred-children table, which names the Edge
warning and its reason for being left · `CLAUDE.md` §"Gates, and the two that
lie", which this would extend to three.
