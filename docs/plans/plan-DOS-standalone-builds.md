# plan-DOS-standalone-builds

**Spec:** `docs/specs/spec-DOS-standalone-builds.md` · **Size:** Small · **Surface:** `packages/app-mcp`

Two files change. Nothing outside `packages/app-mcp` is touched.

---

## Slice 1 — the preflight (AC1, AC2, AC3)

**New:** `packages/app-mcp/scripts/contract-build.mjs`

One exported function, `missingContractOutput(contractDist)`, returning the
first required path that is absent or empty, else `null`. It is a separate
module for one reason: `scripts/build.mjs` ends in a top-level `await main()`,
so importing it to test it would run a build.

Required paths, chosen from what the build actually consumes:

| Path | Consumed by |
|---|---|
| `dist/index.d.ts` | `tsc -p tsconfig.build.json` resolving `@dossier/contract` |
| `dist/index.js` | esbuild inlining the contract into the bundle |

Checking both is what makes AC3 true: `index.d.ts` alone would pass a `dist`
that `tsc` accepts and esbuild then fails on. A zero-byte file counts as
missing — a truncated write is the failure mode this exists to catch, and a
present-but-empty file is indistinguishable from a partial one at this level.

**Changed:** `packages/app-mcp/scripts/build.mjs`

`main()` calls it as its **first** statement, ahead of `rm(dist)` — that
ordering is AC2 and is the whole reason the check is not simply left to `tsc`.
On a hit: write the message to stderr and `process.exit(1)`.

The message names the missing path, says why this package needs it, and gives
turbo's command first with the direct one as an alternative. Naming turbo first
is AC5 — the remedy defers to the ordering that already exists rather than
implying a second one.

**Tests:** `packages/app-mcp/src/contract-build.test.ts` — absent directory,
empty directory, declarations without the bundle, zero-byte file, and the
complete case. Fixtures are `mkdtemp` directories; nothing touches the real
`packages/contract`.

## Slice 2 — the race (AC4, AC5)

**New:** `packages/app-mcp/turbo.json`

```json
{ "extends": ["//"], "tasks": { "test": { "dependsOn": ["^build", "build"] } } }
```

`^build` is restated because a task's `dependsOn` replaces rather than extends
the root's. Dropping it would take the contract out of `test`'s dependencies and
trade this race for a worse one.

Scoped to this package because this package is the only one whose test rebuilds
it: `pack.test.ts` → `pnpm pack` → `prepack` → `scripts/build.mjs`. Putting it
in the root `turbo.json` would serialise `test` behind `build` for every
package, costing gate parallelism to fix a problem only one package has.

**Verification** is the instrumentation from spec §1.3, re-run: two invocations
of `scripts/build.mjs` during one cold gate, with **no overlapping window**.
That is the direct assertion; a green gate is not, because the gate has been
passing through the race all along.

## Gates

1. `pnpm exec turbo run lint typecheck build test --force` — assert
   `Cached:  0 cached`, and every package's test count.
2. **The standalone path, directly** — the command from the brief, with its
   captured exit code, showing the sentence and not a stack trace.
3. **The `dist` is intact after a failed standalone build** (AC2).
4. **Cold turbo still passes** with `packages/contract/dist` absent (AC5 — the
   fix must not have introduced an ordering turbo disagrees with).
5. `git diff --stat` against `packages/mcp` is empty.

## Out of scope

Everything in spec §5. `apps/api`, `apps/web`, `apps/admin` and
`packages/contract` are not touched.
