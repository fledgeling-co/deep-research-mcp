# DOS-api-build-typecheck — a build that emits a broken artifact and exits 0

**Surface:** api · **Priority: P1** · Measured by `DOS-standalone-builds` while
checking which other packages share the sibling-`dist` shape. It is the one it
found that is genuinely dangerous, and it is worse than the item it was found
beside.

## The ask

With `packages/contract/dist` absent, four packages were measured:

| Package | Command | Exit |
|---|---|---|
| `apps/web` | build | 1 — names `@dossier/contract` and `dossier-app-mcp/rpc` |
| `apps/admin` | build | 1 |
| `apps/api` | typecheck | 1 |
| **`apps/api`** | **build** | **0 — and the artifact is broken** |

`apps/api` builds with SWC, which strips types without checking them. So the
build cannot fail on a type error: it emits JavaScript for source that does not
typecheck and reports success.

## Why this outranks the item it was found in

Every other gate defect this fleet has recorded *under*-reports work — turbo
replays cache, `swift test` prints a green zero, `rm -rf .build` clears nothing.
Those waste time. This one is different in kind: it **produces an artifact that
is wrong and calls it good.** Nothing downstream re-checks it.

The two-instrument split is the trap. `typecheck` is the only task that would
catch it, so anyone who runs `build` alone — a deploy step, a Dockerfile, a
release script, a developer in a hurry — gets a green light on code that does
not compile. It is exactly the shape of `DOS-admin-build-error` (P2, prints an
error and exits 0) with the polarity reversed: that one is noisy and harmless,
this one is silent and not.

## What "done" looks like

- Name precisely which of `apps/api`'s build steps is type-blind and what it
  emits when types are wrong. SWC-strips-without-checking is the hypothesis, not
  the finding.
- A build that fails when the types do not check — either by running `tsc
  --noEmit` as part of the build task, or by declaring the dependency so the
  build cannot start with an unbuilt contract. Do **not** simply document it: a
  gate whose correctness depends on the operator also running a second command
  is the defect, not the fix.
- **Check every deploy path that runs `build` without `typecheck`** — Vercel,
  any Dockerfile, any release workflow. That list is the actual blast radius,
  and it is the part a code-level fix does not tell you.
- One test that fails if the build ever again exits 0 on source that does not
  typecheck.

## Read first

`apps/api/package.json` (the `build` and `typecheck` scripts) · `turbo.json` ·
`spec-DOS-standalone-builds.md`, which carries the four measurements above and
the reasoning for stopping at `packages/app-mcp` rather than editing contended
packages · `CLAUDE.md` §"Gates, and the two that lie", which this makes six.
