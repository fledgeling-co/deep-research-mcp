# DOS-e2e-worktree-env — no runner can verify a browser flow

**Surface:** web / tooling · **Priority: P2** · Measured by
`DOS-fleet-link-surface`, which hit it, proved it pre-existing, and correctly
declined to fix it inside an unrelated item.

## The ask

The Playwright harness cannot sign a browser in from a fresh worktree. Measured
against base rather than assumed:

| Tree | Result |
|---|---|
| base | **17 failed / 5 passed** |
| the branch | **17 failed / 6 passed** — same failure set |

The extra pass is the branch's own new case, which uses `signedLink` and so
never needs a session. Cause: `MONGODB_URI` is unset, because the gitignored
`.env.local` carries only `DEV_LOGIN_ENABLED`. Supplying it by hand made things
worse (21 failed / 2 passed, 12.2 minutes) and is recorded as non-comparable
rather than as a second data point.

## Why it matters more than 17 red tests

**The consequence is that a whole class of assertion cannot be exercised by any
runner in this fleet.** `DOS-fleet-link-surface` updated three e2e assertions
that sit in dev-login-dependent cases; all three are correct by reading and
**none of them ran**. That is a stated limit rather than a green, which is the
honest handling — but the next runner may not state it, and an unexercised
assertion is indistinguishable from a passing one in a report.

It also compounds a finding from the same item: **a green `pnpm gate` says
nothing about Playwright at all.** `e2e/fleet-link.spec.ts` asserted
`toEqual({ state: 'linked' })`, which that change makes wrong, and the workspace
gate was green over it the whole time. It was found by reading the suite, not by
running anything. So the e2e lane is both outside the gate *and* unable to run —
two independent reasons a browser-flow regression reaches a human unchallenged.

## What "done" looks like

- A fresh worktree can run the e2e suite and sign in, with whatever the harness
  needs supplied by the harness rather than by a gitignored file that exists on
  one machine. Name what those variables are and where a runner is meant to get
  them.
- The pre-existing 17 are triaged: how many are the env gap alone, and how many
  are real. That number is currently unknown, and "17 fail on base" is being
  used as a baseline by items that have no way to tell those apart.
- **A skip or an unrun case is reported as such.** The rule this fleet already
  applies to Mongo — report a SKIP as a skip, never as a pass — extended to the
  e2e lane, ideally by something that fails when the suite silently runs zero
  browser-session cases.
- State plainly whether `pnpm gate` should run Playwright at all. It may well be
  right that it does not; what is wrong is that nothing says so, so a green gate
  reads as covering it.

## Read first

`apps/web/e2e/` · `apps/web/.env.example` and whatever documents `.env.local` ·
`spec-DOS-fleet-link-surface.md`, "Two things worth flagging", which carries both
measurements and the non-comparable second attempt ·
`spec-DOS-e2e-hardening.md` for what the harness was built to do.
