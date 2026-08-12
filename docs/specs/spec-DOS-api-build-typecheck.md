# spec-DOS-api-build-typecheck — a build that emits a broken artifact and exits 0

**Status:** Done (on branch, not merged) · **Priority:** P1 · **Surface:** tooling · `apps/api`
**Brief:** `docs/features-to-triage/DOS-api-build-typecheck.md`
**Observed by:** `DOS-standalone-builds` §2 (the survey table's one silently-green row)

---

## 1. The hypothesis was right, and the mechanism is one line of config

The brief proposed SWC-strips-without-checking and asked for it to be confirmed
rather than assumed. It is confirmed, and it is not an inherent property of SWC —
it is a setting, switched off:

`apps/api/nest-cli.json`

```json
{ "compilerOptions": { "builder": "swc", "typeCheck": false, "deleteOutDir": true } }
```

`nest build` with the SWC builder supports `typeCheck`, which forks a type
checker alongside the transform. It is `false`. So the build is type-blind by
configuration, not by the limits of the tool.

### 1.1 Measured, both instruments, same source

A deliberate type error was placed in `apps/api/src/__typeblind_probe.ts`:

```ts
export function probe(): number {
  const n: number = 'this is a string, not a number';
  return n.toFixed(2) as unknown as number;
}
```

```
$ pnpm --filter api exec tsgo --noEmit ; echo "EXIT=$?"
src/__typeblind_probe.ts(3,9): error TS2322: Type 'string' is not assignable to type 'number'.
EXIT=1

$ pnpm --filter api exec nest build ; echo "EXIT=$?"
> SWC Running...
Successfully compiled: 199 files with swc (147.46ms)
EXIT=0
```

Two instruments, one truth, opposite verdicts. The build does not merely fail to
report the error — it prints **`Successfully compiled`**.

### 1.2 What it emits

Not a stub, not an empty file. Working JavaScript that is wrong:

```js
function probe() {
    const n = 'this is a string, not a number';
    return n.toFixed(2);
}
```

`n.toFixed` is `undefined` on a string. This is a `TypeError` at the moment the
line runs — in production, in a request handler, having passed a green build.
The type annotation that would have caught it was erased by the only step that
was asked to look at it.

## 2. `apps/api` is the only one of the three, and that is what makes it dangerous

The brief asked whether `apps/web` and `apps/admin` share the shape, and noted
correctly that their exit-1 in the `DOS-standalone-builds` survey was measured
against a **missing module**, which is a different failure from a **type error**.
Measured separately, with the same class of deliberate type error and every
`dist` present:

| App | build command | on a real TYPE error | type-checks? |
|---|---|---|---|
| `apps/web` | `next build` | **exit 1** — `TS2322: Type 'string' is not assignable to type 'number'` | yes |
| `apps/admin` | `next build` | **exit 1** — same | yes |
| `apps/api` | `nest build` | **exit 0** | **no** |

Neither `next.config.ts` sets `typescript.ignoreBuildErrors`, so Next's default
type check is live in both. The repo therefore already has an implicit invariant
— **a green `build` means the types check** — that holds in two of three apps and
is silently false in the third. That inconsistency is the defect. An operator who
learned the invariant from `web` or `admin` is wrong exactly once: on the app
whose artifact is a long-running server.

## 3. The blast radius — every path that runs `build` without `typecheck`

Enumerated exhaustively across `vercel.json`, every `Dockerfile`, every workflow
in `.github/workflows/`, and every script in every `package.json`.

| Path | Command | Runs `typecheck`? | Exposed? |
|---|---|---|---|
| **`apps/api/Dockerfile`** (builder stage) | `pnpm turbo run build --filter=api` | **no** | **YES — this is the one** |
| `apps/web/Dockerfile` (builder stage) | `pnpm turbo run build --filter=web` | no | no — `next build` type-checks |
| `.github/workflows/apps.yml` · `gate` | `turbo run lint typecheck build --force` | yes | no |
| `.github/workflows/apps.yml` · `test` | `turbo run build --filter='./packages/*' --force` | no | no — packages only, not `api` |
| `.github/workflows/apps.yml` · `e2e` | `turbo run build --filter='./packages/*' --force` | no | no — packages only |
| `apps/web/vercel.json` | no `buildCommand`; framework default `next build` | no | no — `next build` type-checks |
| `apps/admin/vercel.json` | no `buildCommand`; framework default `next build` | no | no — `next build` type-checks |
| root `package.json` · `build` | `turbo run build` | no | yes, for a human who runs it |
| root `package.json` · `gate` / `gate:all` | includes `typecheck` | yes | no |
| `.github/workflows/release.yml`, `release-app-mcp.yml` | engine / app-mcp only | n/a | no — neither touches `apps/api` |

**One deploy path is genuinely exposed: `apps/api/Dockerfile`.** It is also the
only path in the table that produces a *deployed server artifact* from the
type-blind build. CI is not exposed — `apps.yml`'s gate job runs `typecheck`
alongside `build` and additionally greps the `Cached:` line to prove the force
took. Neither Vercel project is exposed, because neither is `apps/api`: Vercel
serves `web` and `admin`, both of which type-check in `next build`.

So the honest reading is **narrower than the brief feared and still real**: the
one place this ships is the API's container image.

## 4. Is the split a defect, or a deliberate design?

The brief invited the answer that a fast type-stripping build beside a separate
`typecheck` task is a normal monorepo choice. **It is — in general.** Turbo runs
both, `apps.yml` runs both, and splitting the transform from the check is
standard practice with SWC and esbuild.

**But the pattern is only sound while every artifact-producing path runs both
instruments, and this repo has one that does not.** `apps/api/Dockerfile` is the
measured counterexample, and it is not a hypothetical: it is the file that builds
the image that runs in production.

Fixing only the Dockerfile leaves the invariant caller-maintained — it has
already been dropped once, and any future consumer of `build` (a second
Dockerfile, a fly/railway config, a developer building before a manual deploy)
re-inherits the hole. So the fix moves the invariant **into the task**: after
this change, `build` exiting 0 means the artifact is type-sound, which is exactly
what it already means for `web` and `admin`.

That is the finding stated plainly: **the split is a defensible design; this
instance of it is a defect, because the one path that produces the deployed
artifact runs only the blind half.** Both halves get fixed.

## 5. What is delivered

1. **`apps/api/tsconfig.build.json`** (new) — `include: ["src/**/*.ts"]` only.
   It deliberately does *not* inherit `tsconfig.json`'s `include`, which reaches
   into `test/**` and `../admin/lib/api-admin.ts`. Two reasons: the build should
   check exactly what it emits, and the cross-app file is unavailable in the
   pruned Docker context (§5.1).

2. **`apps/api/package.json`** — `build` becomes
   `tsgo --noEmit -p tsconfig.build.json && nest build`.

   `tsgo` rather than turning on `nest-cli`'s `typeCheck`, on purpose. That
   option works (measured: exit 1, 5.96s vs a 3.48s baseline) but drives nest's
   bundled **`tsc`**, while the `typecheck` task uses **`tsgo`** — which would
   install a *second* two-instrument split to fix the first one. Same binary in
   both places means `build` and `typecheck` cannot disagree. It is also faster
   (2.2s for the src-only check) and, being first in the `&&`, it fails *before*
   `deleteOutDir` runs — so a type-failing build leaves the previous `dist`
   intact rather than destroying it, which is the failure mode
   `DOS-standalone-builds` §1.2 recorded against `app-mcp`.

3. **`apps/api/Dockerfile`** — `COPY --from=pruner /repo/tsconfig.base.json .`
   in the builder stage. Required, not cosmetic: see §5.1.

4. **`apps/api/test/build-typecheck.spec.ts`** — the regression test (§5.2).

5. **`CLAUDE.md`** — a fifth entry under "Gates, and the two that lie", and the
   first one in that list that produces a *wrong artifact* rather than
   mis-reporting work.

### 5.1 `turbo prune` does not carry root configs, and that blocks the fix

Measured. `pnpm exec turbo prune api --docker` produces a context containing
`turbo.json`, `package.json`, `pnpm-workspace.yaml`, `.gitignore`, and exactly
two packages — `apps/api` and `packages/contract`:

```
$ find /tmp/pruneout/full -maxdepth 2
full/turbo.json  full/package.json  full/pnpm-workspace.yaml  full/.gitignore
full/apps/api    full/packages/contract

$ ls /tmp/pruneout/full/tsconfig.base.json
ls: No such file or directory
```

`apps/api/tsconfig.json` opens with `"extends": "../../tsconfig.base.json"`. That
file is **absent from the pruned context**, and there is no prune flag that adds
it. Today this is latent — SWC reads `.swcrc`, never a tsconfig — but the moment
the build type-checks, the Docker build fails on a missing extends target. Hence
the explicit `COPY`.

`apps/admin` is absent from that context too, which is the second reason the
build check runs off `tsconfig.build.json` rather than `tsconfig.json`: the
latter's `include` of `../admin/lib/api-admin.ts` cannot resolve there. That file
is needed only by `apps/api/test/admin-hop.spec.ts` — a test, never source — so
excluding it from the *build* check loses no coverage. The `typecheck` task keeps
the full `tsconfig.json` and goes on checking both.

`tsgo` itself is available in the pruned builder: `@typescript/native-preview` is
a devDependency of `apps/api` resolved through the catalog, and prune carries
`pnpm-workspace.yaml`, so `pnpm install --frozen-lockfile` installs it.

### 5.2 The regression test, and why it does not spawn `pnpm build`

The obvious test — write a bad file into `apps/api/src`, run the real build,
assert non-zero — is **unsafe in this repo**, and the reason is already on
record. `DOS-standalone-builds` §1.3 proved that `turbo.json` gives `build` and
`test` the same single `^build` dependency and **no task depends on its own
package's build**, so `api#build` and `api#test` are free to run concurrently —
measured there at 2,301 ms of overlap in `app-mcp`. A test that wrote a type
error into `src/` could be doing so *while the real build is reading that
directory*, turning a passing gate red at random or, worse, feeding the error
into a genuine artifact.

So the test asserts the same claim without touching `src/`, in two legs that
together mean "the build fails on source that does not typecheck":

- **Behaviour** — build a sandbox in `os.tmpdir()`: the repo's real
  `tsconfig.base.json`, a copy of the real `tsconfig.build.json`, and one source
  file with a type error. Run the **same `tsgo` binary the build script runs**.
  Assert non-zero and assert `TS2322` in the output. Then swap in a well-typed
  file and assert zero — so the test proves it can tell the two apart, rather
  than passing because the command is broken.
- **Wiring** — parse `apps/api/package.json` and assert `build` runs a
  `--noEmit` check *before* `nest build`, and that `nest-cli.json` still uses the
  SWC builder. This is the leg that fails if someone reverts the fix, and it is
  the reason the behaviour leg cannot be satisfied by a build that skips the
  check entirely.

## 6. Out of scope, reported not fixed

- **`npx turbo@latest prune` in both Dockerfiles** is an unpinned major: a turbo
  3 release changes the build with no diff in this repo. Real, unrelated to types,
  and touching it would change `apps/web`'s deploy in a P1 about `apps/api`.
- **`apps/web/Dockerfile`** also runs `build` without `typecheck`, but `next
  build` type-checks, so it is not exposed. Left alone.

---

## 7. Progress

Delivered on `feature/DOS-api-build-typecheck`, three commits, **not merged**.

### 7.1 The demonstration, before and after

Identical probe file, identical commands, same worktree.

```
BEFORE                                        AFTER
$ pnpm --filter api typecheck                 $ pnpm --filter api typecheck
  EXIT=1  TS2322                                EXIT=1  TS2322
$ pnpm --filter api build                     $ pnpm --filter api build
  Successfully compiled: 199 files with swc     src/…(2,9): error TS2322: …
  EXIT=0   <-- the defect                       EXIT=1   <-- fixed
  dist/…/__typeblind_probe.js EMITTED           nothing emitted; previous dist intact
```

The emitted file, before:

```js
function probe() {
    const n = 'this is a string, not a number';
    return n.toFixed(2);
}
```

### 7.2 The deploy path, proved end to end

The pruned Docker context was rebuilt outside Docker, following the Dockerfile's
own stage order (`out/json` → `pnpm install --frozen-lockfile` → `out/full`):

| Case | `pnpm turbo run build --filter=api` |
|---|---|
| pruned context, **no** `COPY tsconfig.base.json` | **exit 2** — `@dossier/contract:build: error TS5083: Cannot read file '…/tsconfig.base.json'` |
| pruned context, **with** the COPY | **exit 0** — 2 tasks, `Cached: 0 cached` |
| pruned context, with the COPY, type error added | **exit 1** — `TS2322` |

The middle row is the fix working; the first row is a **pre-existing break this
item did not cause**: the contract's own `tsc` build already could not resolve
`tsconfig.base.json` in the pruned context, so `docker build` on
`apps/api/Dockerfile` was failing before the type check was ever added. The last
row is the deploy path now failing closed on bad types, which is the point.

### 7.3 Gate

`pnpm exec turbo run lint typecheck build test --force --concurrency=1`
→ **exit 0**, `Tasks: 24 successful, 24 total`, `Cached: 0 cached, 24 total`.

Counts: api **1228** (baseline 1221 + the 7 new), contract 698, web 427,
admin 57, app-mcp 255.

`--concurrency=1` is a **contention** accommodation, measured rather than
assumed. The first forced run at full concurrency failed `api#test` with 52
failures, the second with 95 — **every one of them `Exceeded timeout of 5000 ms
for a hook`, not one an assertion**, all in Mongo-backed suites, with the machine
at load average 526–579 from work outside this fleet. Mongo was up throughout
(`nc -z 127.0.0.1 27017` open; the harness printed `[mongo] reachable`). Run
serially on the same tree at load 526, `jest --runInBand` passed **1228/1228,
exit 0**. No timeout was raised.

### 7.4 The guard caught its own author

The first gate run failed `api#typecheck` on `test/build-typecheck.spec.ts`:
`noUncheckedIndexedAccess` makes `pkg.scripts.build` `string | undefined`. Fixed
in its own commit. Worth recording because it is the instrument in this item
doing exactly what the item is about — the type check finding a defect that the
transform would have shipped.

### 7.5 Reviews

`external-model-clis: off` (ORCHESTRATOR.md) — **codex: opted out
(ORCHESTRATOR.md) -> claude** at all three points the pipeline routes
out-of-family (spec review, plan review, completeness critic). The design call
between `nest-cli`'s `typeCheck: true` and `tsgo -p tsconfig.build.json` went to
`claude-fable-5` at high effort with the measurements attached; it chose the
same option for the same reason (one checker, not two) and contributed the
`turbo prune` finding that root configs are never carried — which is why the
`COPY` exists. It also flagged `npx turbo@latest` as an unpinned major, recorded
in §6 and left alone.

### 7.6 Deferred

Nothing deferred from this item. Two things reported and deliberately not
touched, both in §6: the unpinned `npx turbo@latest prune` in both Dockerfiles,
and `apps/web/Dockerfile`'s build-without-typecheck, which is not exposed
because `next build` type-checks.
