# DOS-env-completeness — catch the secret nobody wrote down

**Surface:** api · web · tooling · **Priority: P2** · Deferred by
`DOS-env-hygiene`.

## The ask

`DOS-env-hygiene` shipped `scripts/env-example-lint.mjs`, which sweeps all seven
`.env.example` files and fails on a **duplicated** key. It cannot see an
**omitted** one, and there are at least two: `INTERNAL_NOTIFY_SECRET` and
`WEB_INTERNAL_URL` are read by `apps/api` and appear in no `.env.example` at all.

Both were found by reading, which is the reason to build the tool: a secret that
exists only in someone's shell is a deploy that works on one machine.

## What "done" looks like

- A sweep over the codebase for `process.env.X` reads, reconciled against the
  `.env.example` files, failing on anything read and never documented.
- It runs in the gate, like its sibling does.
- **It distinguishes required from optional.** Plenty of reads are legitimately
  optional — `MONGODB_URI` and `REDIS_URL` are absent by design on the free tier,
  and the module warns and falls back. A tool that demands every optional var be
  documented as required will be switched off within a week.
- The two known omissions are documented as part of this, with the right
  required/optional classification for each.
- It skips `.claude/` and `.worktrees/`, for the reason the existing lint does:
  without that it walks sibling agents' checkouts and the gate stops being
  deterministic.

## Read first

`scripts/env-example-lint.mjs` and its test (`apps/web/lib/env-example.test.ts`)
— follow the established shape rather than inventing a second one —
`spec-DOS-env-hygiene.md` §D1, and `spec-DOS-auth-billing.md` §9 item 4, which
named the two omissions first.
