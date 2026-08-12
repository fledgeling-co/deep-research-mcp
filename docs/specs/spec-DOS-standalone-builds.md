# spec-DOS-standalone-builds — a package that only builds inside turbo

**Status:** Ready for Work · **Priority:** P2 · **Surface:** tooling · `packages/app-mcp`
**Brief:** `docs/features-to-triage/DOS-standalone-builds.md`
**Observed by:** `DOS-macos-credential` §7.1 (the "two unrelated fragilities" note)

---

## 1. Both halves of the observation are real, and the race has a different cause than anyone guessed

The brief carried two claims and invited me to close either as a phantom. Neither
is a phantom. The second one is real for a reason nobody proposed.

### 1.1 The standalone build fails — reproduced, exit 1

On a worktree whose `packages/contract/dist` does not exist:

```
$ rm -rf packages/contract/dist && pnpm --filter dossier-app-mcp build
src/control.ts(20,8): error TS2307: Cannot find module '@dossier/contract' or its corresponding type declarations.
  … 16 further errors, most of them cascade noise (implicit any, 'not assignable to never') …
node:internal/errors:983
  const err = new Error(message);
              ^
Error: Command failed: tsc -p …/packages/app-mcp/tsconfig.build.json
    at genericNodeError (node:internal/errors:983:15)
    …
  status: 2,
$ echo $?
1
```

It is **deterministic, not flaky**, and it dies at step 1 (`tsc`) — esbuild is
never reached, so the failure the brief anticipated from the bundler is not the
one that fires first. What a contributor gets is seventeen TypeScript errors in
files they did not touch, followed by a raw Node stack trace. Nothing in it names
`packages/contract`, and nothing names a command to run.

### 1.2 A failed build leaves a dist that looks populated and is wrong

`main()` does `rm -rf dist` and `mkdir dist` **before** invoking `tsc`, and
TypeScript emits declarations despite type errors (there is no `noEmitOnError`).
So the failure above leaves **14 `.d.ts` files and no JavaScript at all** — the
esbuild step never ran.

That is not cosmetic. It destroys a working `dist` in order to leave a broken
one, and the broken one is type-resolvable, so a consumer fails later and
elsewhere. `apps/web` is the consumer that sees it: with app-mcp in that state,
`pnpm --filter web build` fails with `Module not found: Can't resolve
'dossier-app-mcp/rpc'` — a missing *bundle*, in a package whose *types* resolved.

This is also, precisely, the "partially written `dist`" the brief hypothesised
as a possible innocent cause of the race. It is not the cause of the race. It is
a second consequence of the same script.

### 1.3 The race is real, and it is `pack.test.ts` re-entering the build

The original note recorded that the first forced turbo run on a cold worktree
failed at this task and every re-run passed. The brief guessed at a partially
written `dist`, a cache miss, or an unfinished `pnpm install`. It is none of
those.

`turbo.json` gives `build`, `lint`, `typecheck` and `test` the same single
dependency, `^build` — the *dependencies'* builds. **No task depends on its own
package's `build`.** So `app-mcp#build` and `app-mcp#test` are free to run at the
same time.

And `app-mcp#test` builds this package too. `src/pack.test.ts`'s `beforeAll` runs
`pnpm pack`, `package.json` declares `"prepack": "node scripts/build.mjs"`, and
that is the **same script** `app-mcp#build` is running — the one whose first act
is `rm -rf dist`.

Proved rather than inferred. `scripts/build.mjs` was temporarily instrumented to
log its pid, lifecycle event and time window, and the gate was run cold:

```
11705 START 1786506381129 lifecycle=build
11824 START 1786506382559 lifecycle=prepack
11705 END   1786506384860 started=1786506381129 lifecycle=build
11824 END   1786506385089 started=1786506382559 lifecycle=prepack
```

Two processes, one directory, **2,301 ms of overlap**. The `prepack` copy began
its `rm -rf dist` 1,430 ms after the `build` copy started and while it was still
running, so it deleted files the build had already emitted; both then wrote into
the directory the other was clearing.

The *overlap* is structural and happens on every gate run. Whether it *fails* is
timing — which is exactly the signature reported: a cold worktree serialises
`contract#build` first, shifting `app-mcp#build` later into `test`'s window, and
a re-run with a warm contract does not. The gate has been passing by luck.

The instrumentation was reverted; it is not part of the delivered change.

## 2. What the other packages do — the survey, measured

Every consumer of `@dossier/contract` was built standalone with
`packages/contract/dist` absent. `@dossier/design-tokens` is **not** in this
class: its `main` is `src/tokens.mjs`, source rather than build output.

| Package | standalone, contract `dist` absent | verdict |
|---|---|---|
| `packages/app-mcp` `build` | **exit 1** — 17 TS errors + raw Node stack trace | worst presentation; **this item's** |
| `apps/web` `build` | **exit 1** — `Can't resolve '@dossier/contract'`, `Can't resolve 'dossier-app-mcp/rpc'` | terse, names the module, not the remedy |
| `apps/admin` `build` | **exit 1** — `Can't resolve '@dossier/contract'` ×6 | same |
| `apps/api` `typecheck` | **exit 1** — TS2307 | same |
| `apps/api` `build` | **exit 0** | **silently green** — see below |

`apps/api` is the odd one and the quiet one. `nest build` compiles with SWC,
which strips types without checking them, so the build succeeds and emits an
artifact whose `require('@dossier/contract')` resolves to a file that does not
exist. It fails at runtime, not at build.

Two packages produce build output a sibling consumes — `@dossier/contract` and
`dossier-app-mcp` — so the shape is repo-wide, not unique to app-mcp. Fixing the
other four is **deferred** (§5): they are terse but not misleading, three of them
are being edited by concurrent siblings this wave, and a P2 tooling item should
not touch four contended packages to improve an error message.

## 3. What this delivers

**AC1 — the standalone build fails with a sentence naming what to run first.**
Before it deletes anything, `scripts/build.mjs` checks the contract's build
output and, if it is absent or incomplete, prints a message naming the missing
path and the command that produces it, and exits 1. No TypeScript cascade, no
Node stack trace.

**AC2 — it fails before destroying a working `dist`.** The check runs ahead of
`rm -rf dist`, so a build that cannot succeed leaves the previous output intact
instead of replacing it with the 14-file wreck of §1.2.

**AC3 — an incomplete `dist` is caught, not just an absent one.** The check tests
for `index.js` and `index.d.ts` specifically. An empty or half-written
`packages/contract/dist` gets the same sentence rather than a confusing tsc
error.

**AC4 — the build and the test stop racing.** `packages/app-mcp/turbo.json`
extends the root config and adds this package's own `build` to `test`'s
`dependsOn`. Two invocations of `scripts/build.mjs` can no longer overlap.

**AC5 — no second build ordering.** AC4 is expressed *in turbo*, as a task
dependency turbo schedules, scoped to the one package that needs it. Nothing
learns to build the contract itself; the message in AC1 defers to turbo by naming
turbo's command first.

**AC6 — the tarball property is unchanged.** `src/pack.test.ts` still proves the
tarball is exactly the `files` array with nothing from `apps/` in it. The
preflight adds a file under `scripts/`, which `files` does not ship, and the
turbo config is not shipped either.

## 4. What this deliberately does not do

**Resolve the contract from source.** The brief offered it as the alternative to
a good error message. It was rejected on evidence: the build's third step
vendors the contract's *emitted* `.d.ts` files into `dist/_contract` and rewrites
the specifier to point at them (`scripts/build.mjs`, `vendorContractTypes`).
Resolving from source would still leave that step needing built declarations, so
"from source" would mean building the contract from inside app-mcp's build — the
second build ordering the brief forbids, and the one that could disagree with
turbo's.

**Build the contract automatically when it is missing.** Same reason, stated
plainly: it is the forbidden thing.

**Raise any timeout, or touch `packages/mcp`.** Neither is implicated.

## 5. Deferred children

| Child | Why |
|---|---|
| **`apps/api` builds green against a missing contract** (§2) | The most dangerous of the four and the least likely to bite — SWC does not typecheck, so `nest build` emits a broken artifact and exits 0. Fixing it means either a `prebuild` assertion or making the build typecheck, in a package a sibling is editing this wave. |
| **`apps/web` / `apps/admin` name the module but not the remedy** | Their errors are terse but honest, unlike app-mcp's. A shared `prebuild` assertion across the three consumers would make the whole repo uniform; it touches three contended `package.json` files for a P2 message improvement. |
| **`test` does not depend on `build` anywhere else** | AC4 is scoped to app-mcp because app-mcp is the only package whose test rebuilds it. If another package ever packs itself in a test, it inherits the same race and the same fix. |

---

## 6. Progress

**Status: delivered on `feature/DOS-standalone-builds`, stopped before merge.**

### What backs each criterion

| AC | Evidence |
|---|---|
| AC1 sentence, not a stack trace | The reproduction re-run: exit 1, the message, no `error TS`, no `node:internal`. |
| AC2 fails before destroying `dist` | `packages/app-mcp/dist` holds 18 files before a refused build and 18 after. |
| AC3 an incomplete `dist` is caught | `scripts/contract-build.test.mjs`, 11 tests: absent directory, empty directory, declarations without the bundle, zero-byte file, directory-where-a-file-belongs, and the complete case. |
| AC4 build and test stop racing | `scripts/build.mjs` instrumented over a cold gate. Before: two processes, 2,301 ms of overlap. After: **one invocation**, `lifecycle=build`. |
| AC5 no second build ordering | The cold gate passes with `packages/contract/dist` absent — 24/24, `Cached:  0 cached`. The ordering is a turbo task edge; nothing learned to build the contract. |
| AC6 the tarball property holds | `src/pack.test.ts` green, 10 tests. The two new files are under `scripts/`, which `files` does not ship. |

### The correction the plan did not anticipate

**Ordering `build` before `test` was not the fix, and the first attempt proved
it by moving the race instead of closing it.**

With the task edge in place and nothing else, `prepack` no longer overlapped
`app-mcp#build` — it ran *after* it, which put it inside `web#test`'s window
instead. `web` mounts `dossier-app-mcp/rpc`, and seven of its tests failed on
`Cannot find package 'dossier-app-mcp/rpc'` against a `dist` that `prepack` had
just deleted.

That reframed the defect. It was never the order. `app-mcp#test` **wrote
`app-mcp#build`'s declared output at all**, which is unsound in turbo's model
however it is scheduled, because sibling packages' tasks run concurrently by
design. Four tasks read that directory.

So the second half of the fix is `pack.test.ts` packing without firing
`prepack`, leaving `dist` with exactly one writer and every reader ordered after
it. The task edge stays, and is now load-bearing for a better reason: the test
*reads* the build's output, so it must run after it.

Done with `npm_config_ignore_scripts` rather than `--ignore-scripts`, which
pnpm 10 rejects on `pack` (`Unknown option: 'ignore-scripts'`). Verified against
a control: with the variable set, `dist/index.js`'s mtime holds still across a
pack; without it, it moves.

### Gate

`pnpm exec turbo run lint typecheck build test --force`, from a cold tree with
`packages/contract/dist` and `packages/app-mcp/dist` removed:

```
 Tasks:    24 successful, 24 total
Cached:    0 cached, 24 total
```

api 1201 · contract 663 · web 422 · admin 51 · app-mcp **255** (was 244; +11
preflight tests). `packages/mcp`: 0 diff lines.

**Run serially (`--concurrency=1`).** Three concurrent attempts failed on
`api#test` alone, every failure line `Exceeded timeout of 5000 ms for a hook`
and not one an assertion, against Mongo-backed specs on a machine carrying load
average ~190 from work that is not this fleet. `api` alone: 1201/1201, exit 0.
The other five non-successful tasks in those runs exited 130 — cancelled when
`api#test` died, not failed. No timeout was raised.

`external-model-clis: off` — **codex: opted out (ORCHESTRATOR.md) → claude.**
Every review pass here was in-family, which the repo's marker makes the correct
outcome rather than a degradation.
