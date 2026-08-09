# DOS-source-hygiene — three small things, each found in passing

**Surface:** api · tooling · **Priority: P2** · Deferred by
`DOS-env-completeness` (1, 2, 3) and `DOS-notice-durability` (3).

## The ask

Four items, each real, each named by the feature that tripped over it.

1. **A test hook in deployed source.** `apps/api/src/push/apns.client.ts:446`
   reads `APNS_HOST` to point a real client at a local server. Its own comment
   says that is what it is for. A host override that ships is a host override
   that can be set in production.
2. **`deviceSchema` declares an `id` path without `{ id: false }`.** Mongoose
   adds a virtual `id` by default; declaring one alongside it is the kind of
   near-duplicate that reads correctly and behaves oddly.
3. **The reverse env sweep — declared and never read.** `env-completeness-lint`
   catches a variable read and never documented. The opposite (documented,
   never read) is dead configuration that people go on setting.
4. **Shell and Swift env reads are not swept at all.** `scripts/*.sh` and the
   fastlane files read environment this repo never checks.

**Not in scope, and deliberately:** `apps/api/dist` was reported as checked in.
It is not — `git ls-files apps/api/dist` returns nothing. It is untracked build
output, which is what it should be. Recorded here so nobody re-files it.

## What "done" looks like

- `APNS_HOST` is unreachable in a production build, or gone. Say which and why;
  a comment explaining a hazard is not a control.
- The lint's two directions live in one tool with one report, not two scripts.
- Shell and Swift reads are swept or explicitly out of scope with a stated
  reason — a sweep that silently covers only TypeScript is the same shape of
  half-answer as the duplicate-only lint this replaces.
- All of it runs in the gate.

## Read first

`scripts/env-completeness-lint.mjs`, `scripts/env-example-lint.mjs`,
`spec-DOS-env-completeness.md` §D, `apps/api/src/push/apns.client.ts`.
