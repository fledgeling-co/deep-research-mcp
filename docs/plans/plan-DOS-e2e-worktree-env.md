# plan-DOS-e2e-worktree-env

**Spec:** `docs/specs/spec-DOS-e2e-worktree-env.md` · **Tier:** Small · **Branch:** `feature/DOS-e2e-worktree-env`

An investigation first, a fix second. The measurement order matters more than the
code order, because the item's premise was that the cause was unproven — so
nothing is changed until each cause has been observed.

## Phase 1 — measure, changing nothing

| Run | Tree | Purpose |
|---|---|---|
| A | fresh worktree, unbuilt, no env | what a runner actually lands in |
| B | built, no env | the state the inherited `17/5` baseline was really taken from |

Both recorded passed/failed/skipped verbatim, including a run that produces no
counts at all — which A did.

## Phase 2 — triage the 17 structurally

Not by re-running until a number matches. `fleet-link.spec.ts` is split by
whether a case calls `signIn()`; that predicate is compared against every
measurement on the record (base 17/5 of 22, branch 17/6 of 23, "identical failing
set"). Confirmed against Run B's own per-file failure counts, then **proved** by
Run C: supplying the environment turns all 17 green with no assertion edited.

## Phase 3 — the harness supplies its own environment

1. `e2e/support/env.ts` — one place holding the database, Redis, JWT secret and
   dev-login values. Committed literals; a local address and a database name are
   not credentials. If any of it had needed a real secret the leg would have been
   gated and documented, never invented.
2. `playwright.config.ts` — the web `webServer` gets that environment; the API
   `webServer` gets `env -u MONGODB_URI -u REDIS_URL`, because
   `PersistenceModule.forRoot()` switches 13 adapters on the name's mere
   presence and an empty string does not disarm it.
3. `.env.local` is no longer allowed to win on the six harness-owned names. That
   file is gitignored, so anything depending on it is unrunnable everywhere else.
4. `e2e/support/reports.ts` takes its URIs from `env.ts` instead of defaulting to
   ports 27099/6399, which were documented but never listening.

## Phase 4 — make an unrun case say so

1. `e2e-global-setup.ts` — refuses to start on an unbuilt workspace, an
   unreachable Mongo or an unreachable Redis, naming the command that fixes each.
   One sentence instead of seventeen symptoms.
2. `e2e/support/session-guard.ts` — a reporter that fails the run when no case in
   a session-dependent spec passed. Fails closed: a spec it cannot read counts as
   session-dependent.
3. `e2e/support/session.ts` — one `signIn`, replacing two copies whose assertion
   message named a cause it never checked (404 vs 500 have different fixes).

Both instruments get a negative control, per CLAUDE.md's rule that a predicate
matching nothing and an honest empty result are the same output.

## Phase 5 — write down what the gate does not cover

Root `CLAUDE.md`, as the seventh entry in "Gates, and the seven that lie":
`pnpm gate` does not run Playwright, should not, and here is the table saying
which question each command answers.

## Out of scope, stated

- **No `apps/api` source change.** The store selector is described, not altered;
  the harness works around it from the caller's side.
- No UI, no mock, no token, no `design/` change. This item renders no pixel.
- `packages/mcp` — 0 diff lines.
- Raising a timeout to green anything.
