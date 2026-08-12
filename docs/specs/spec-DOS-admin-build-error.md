# spec-DOS-admin-build-error — a build that prints an error and succeeds

**Status:** Done (on branch, not merged) · **Priority:** P2 · **Surface:** tooling · `apps/admin`
**Brief:** `docs/features-to-triage/DOS-admin-build-error.md`
**Observed by:** `DOS-mac-networking`, confirmed against two independent gate logs
**Sibling:** `spec-DOS-api-build-typecheck.md` — the same family, one stage later

---

## 0. The answer, first

**The build should not be failing, and the emitted bundle is correct.** The word
`error` is a **fixed label inside Turbopack that has no severity variant** — it
cannot say "warning" even when the diagnostic is one. Turbopack states the real
severity on the line immediately above it: `encountered 1 warning`.

So this is *not* `DOS-api-build-typecheck` one stage earlier. That one emitted a
**wrong artifact** under a green light. This one emits a **correct artifact**
under a misleading word. The two look alike in a log and are opposite in kind,
and telling them apart is the whole value of the item.

There is still a real defect underneath, and it is not the label: **`instrumentation.ts`
drags the entire admin auth module — `node:crypto`, `jose`, `resend`, `ioredis`,
`next/headers` — into the Edge runtime graph in order to read two environment
variables.** That is what produces the diagnostic, and it is worth fixing on its
own terms.

---

## 1. What the build actually prints

Captured verbatim from `pnpm exec turbo run build --filter=admin --force`, exit `0`:

```
admin:build: ✓ Compiled successfully in 3.0s
admin:build:   Running TypeScript ...
admin:build:   Finished TypeScript in 2.0s ...
admin:build: Turbopack build encountered 1 warning:
admin:build: ./apps/admin/lib/auth-admin.ts:4:1
admin:build: Warning: A Node.js module is loaded ('node:crypto' at line 4) which is not supported in the Edge Runtime.
admin:build:     Learn More: https://nextjs.org/docs/messages/node-module-in-edge-runtime
...
admin:build: Ecmascript file had an error
admin:build:
admin:build: Import traces:
admin:build:   #1 [App Route]:        ./apps/admin/lib/auth-admin.ts ← ./apps/admin/app/api/admin-auth/verify/route.ts
admin:build:   #2 [Edge Instrumentation]: ./apps/admin/lib/auth-admin.ts ← ./apps/admin/instrumentation.ts
admin:build:   #3 [Instrumentation]:  ./apps/admin/lib/auth-admin.ts ← ./apps/admin/instrumentation.ts
admin:build:   #4 [Server Component]: ./apps/admin/lib/auth-admin.ts ← ./apps/admin/app/subject/[kind]/[id]/actions.ts
admin:build:   #5 [Server Component]: ./apps/admin/lib/auth-admin.ts ← ./apps/admin/app/subject/[kind]/[id]/vault/[provider]/page.tsx
```

Two details the brief did not have, and both change the reading:

- **The header says `1 warning` — singular, and *warning*.** Turbopack counts its
  own issues. There is exactly one, and its severity is warning. `Ecmascript file
  had an error` is therefore not a second diagnostic; it is a sub-heading of the
  same one.
- **There are five import traces, not one.** The brief quoted `#1 [App Route]`.
  Traces are a reachability listing — *every* place the flagged module is reachable
  from — not a list of violations. Only `#2 [Edge Instrumentation]` is an Edge
  entry. `#1` is `nodejs` by explicit declaration (`export const runtime = 'nodejs'`
  in `verify/route.ts:6`); `#3` is the Node instrumentation; `#4`/`#5` are Server
  Components. **Four of the five traces are not Edge and were never a problem.**

## 2. Proof that `error` is a label, not a severity

Turbopack is Rust, compiled into `@next/swc-darwin-arm64`. The string lives in that
binary's string table, and its neighbours are what settle it:

```
$ strings node_modules/.pnpm/@next+swc-darwin-arm64@16.3.0/node_modules/\
@next/swc-darwin-arm64/next-swc.darwin-arm64.node | grep -o "…"

… ignored require · ignored import · ignored Worker constructor
· unresolvable request · Ecmascript file had an error
· Parsing ecmascript source code failed · unknown global
· unsupported property on Node.js process object · circular variable reference …
```

It sits in a run of **module-analysis group titles** of mixed severity — `ignored
require` and `unknown global` are informational, `Parsing ecmascript source code
failed` is fatal. They share one title-emitting path.

**The negative control:** the binary contains no `Ecmascript file had a warning`,
and no `had an issue`. Searched; absent. There is exactly one spelling, so the
title *cannot* vary with severity — it says `error` for a warning because it says
`error` for everything. Severity is carried separately, by the `encountered 1
warning` header.

That is the finding stated plainly: **the string is Turbopack's, not ours, and it
is a defect in Turbopack's diagnostic rendering rather than a fact about this
repo.** We cannot fix the label. We can stop qualifying for it.

## 3. Proof that the emitted bundle is correct

The brief asked for this specifically, and it is the question that separates a noisy
log from a shipped defect. Established by reading the **emitted Edge chunk**, not the
source — `.next/server/edge/chunks/[root-of-the-server]__1htrh-b._.js`, named as the
instrumentation entry by `.next/server/instrumentation/middleware-manifest.json`.

**(a) `register()` is tree-shaken down to environment reads.** The whole of
`assertAdminConfig` is inlined and nothing else of `auth-admin.ts` survives:

```js
e.s(["register",0,function(){try{let e=[];
  if(process.env.ADMIN_JWT_SECRET||e.push("ADMIN_JWT_SECRET"),
     0===(process.env.ADMIN_EMAILS??"").split(",").map(e=>e.trim().toLowerCase())
       .filter(Boolean).length&&e.push("ADMIN_EMAILS"),
     e.length>0)throw Error(`Admin console is not configured: ${e.join(", ")} unset or empty`)
}catch(e){throw Error(e instanceof Error?e.message:"admin config is invalid")}}],78037)
```

**(b) No crypto function reaches the Edge bundle.** `createHmac` and `randomInt`
appear **zero** times in it. `timingSafeEqual` appears three times and is *not* ours
— it is `jose`'s pure-JavaScript fallback (`s.timingSafeEqual=function(e,t){…
i|=e.getUint8(n)^t.getUint8(n)…}`, adjacent to jose's `No matching signature found`),
a byte-comparison loop with no `node:crypto` behind it.

**(c) `node:crypto` is a lazy external that is never invoked.** It appears once, as
`e.x("node:crypto",()=>require("node:crypto"),!0)` — Turbopack's external
registration, whose `require` sits behind a thunk evaluated on first *access*.
Nothing in the tree-shaken `register()` accesses it.

**Conclusion: the Edge instrumentation bundle contains no Node-only code on any
reachable path.** The warning is about the *module graph* — `auth-admin.ts` is
reachable from an Edge entry — and Turbopack raises it during analysis, before the
tree-shaking that removes the problem. It is an honest warning about a real
boundary crossing that the optimiser happens to render harmless.

**Has `apps/admin` been shipping an unverified bundle?** No, and this is worth
stating because the brief flagged it as the more valuable outcome if true. Three
independent reasons: `next build` type-checks (`Running TypeScript … Finished
TypeScript`, and `spec-DOS-api-build-typecheck.md` §2 measured `apps/admin` exiting
**1** on a deliberate type error); the diagnostic's severity is warning, and
Turbopack exits non-zero on an error-severity issue; and the emitted chunk was read
directly and is correct. **The green was earned.**

## 4. The real defect

Not the label, and not the bundle. This:

```ts
// apps/admin/instrumentation.ts
import { assertAdminConfig } from './lib/auth-admin';
```

`instrumentation.ts` runs in **every** runtime the app builds — Node *and* Edge,
because the app has a `proxy.ts`. To call `assertAdminConfig()`, which reads
`ADMIN_JWT_SECRET` and `ADMIN_EMAILS` and nothing else, it imports a module whose
transitive dependencies are `node:crypto`, `jose`, `resend`, `ioredis`,
`next/headers` and `server-only`.

`instrumentation.ts` is the **only** consumer of `assertAdminConfig` in the repo, and
it needs none of that. The module boundary is simply in the wrong place: two env
reads are living inside the trust-domain module (BP §9.5) instead of beside it.

Turbopack's optimiser rescues this today. That is a property of the optimiser, not
an invariant of the code — and relying on a tree-shaker to keep `ioredis` out of an
Edge bundle is exactly the kind of load-bearing accident CLAUDE.md's six gates are
about. Fixing the boundary makes the correctness structural.

## 5. What is delivered

1. **`apps/admin/lib/admin-config.ts`** (new) — a leaf module holding `adminEmails`,
   `isAdminEmail` and `assertAdminConfig`. Its only imports are `server-only`.
2. **`apps/admin/lib/auth-admin.ts`** — imports those three from the leaf and
   re-exports them, so every existing caller and every existing test is unchanged.
3. **`apps/admin/instrumentation.ts`** — imports `./lib/admin-config` instead of
   `./lib/auth-admin`. This is the one line that removes the Edge trace.
4. **`apps/admin/instrumentation.test.ts`** (new) — the assertion, §6.

Nothing is filtered, suppressed, or `eslint-disable`d, and no output is grepped away.
The diagnostic stops because the condition that raises it stops being true.

**Explicitly not done:** `verify/route.ts` and the two Server Components keep
importing `auth-admin.ts`. They are Node-runtime and their use of `node:crypto` is
legitimate — traces `#1`, `#4` and `#5` were never defects, and "fixing" them would
be changing correct code to quiet a listing.

## 6. The assertion, and where it runs

`apps/admin/instrumentation.test.ts`. It walks the **static import graph** from
`instrumentation.ts` across first-party modules and asserts that no `node:` builtin
and no Node-only package (`ioredis`, `resend`, `jose`, `next/headers`) is reachable.

It runs in `apps/admin`'s vitest suite — `pnpm --filter admin test`, which is the
`admin#test` task inside `pnpm gate` — so it executes on every gate, in CI, and
locally, with no build required.

**Why the graph and not a grep of the build log.** The graph is the *cause*; the
printed string is a downstream symptom rendered by a third-party binary whose
wording we do not control and which has changed spelling across Next releases. A
grep for `Ecmascript file had an error` would pass the day Turbopack renames it,
while the boundary violation sat there unguarded. The graph assertion fails in
milliseconds, names the offending import path, and cannot be fooled by a rename.
It also carries a **negative control**: a test that asserts the walker *does* find
`node:crypto` from `auth-admin.ts`, so a walker that silently reaches nothing cannot
pass as a clean result — the rule CLAUDE.md draws from all six lying gates.

---

## 7. Progress — measured

### The build output, before and after

`pnpm exec turbo run build --filter=admin --force`, both times `Cached: 0 cached, 3 total`.

| | before | after |
|---|---|---|
| exit code | `0` | `0` |
| `grep -c 'had an error'` | **1** | **0** |
| `grep -c 'Import traces'` | **1** | **0** |
| `grep -c 'node-module-in-edge-runtime'` | **1** | **0** |
| `grep -ci 'error'` | **4** | **3** — and all three are the worktree's own path, `.worktrees/DOS-admin-build-error/…`. Discounting it: **0**. |
| `grep -ci 'warning'` | 2 | **0** |

The after-build prints the same route table and nothing between
`Generating static pages` and `Finalizing page optimization`.

### The emitted Edge instrumentation bundle

From `.next/server/instrumentation/middleware-manifest.json`:

| | before | after |
|---|---|---|
| chunks | **5** | **2** |
| `[root-of-the-server]` chunk | 217,977 bytes | **does not exist** |
| `node_modules__pnpm_*` chunk | present (jose et al.) | **gone** |
| `react-dom` chunk | present | **gone** |
| total emitted | — | **10,503 bytes** |
| `node:crypto` / `ioredis` / `jose` occurrences | 1 / — / 3 | **0 / 0 / 0** |

The boundary is now structural rather than optimiser-dependent.

### The guard, proved in both directions

`apps/admin/instrumentation.test.ts`, 3 tests, in `pnpm --filter admin test`
(the `admin#test` task of `pnpm gate`).

- **Green on the fix** — no `node:` builtin or Node-only package reachable from
  `instrumentation.ts`.
- **Negative control passes** — the same walker pointed at `lib/auth-admin.ts`
  finds `node:crypto`, `ioredis` and `resend`, so a walker that silently resolved
  nothing cannot pass as a clean result.
- **Mutation-tested** — `instrumentation.ts` was reverted to
  `from './lib/auth-admin'` and the suite went **red, exit 1**, reporting
  `["jose","node:crypto","resend","ioredis"]`. Then restored. A guard that has
  only ever been green is not known to be a guard.

### Gate

`pnpm exec turbo run lint typecheck build test --force` — **exit 0**.

```
 Tasks:    24 successful, 24 total
Cached:    0 cached, 24 total
```

| package | tests | baseline |
|---|---|---|
| `api` | 1228 passed | 1228 ✓ |
| `@dossier/contract` | 698 passed | 698 ✓ |
| `web` | 427 passed, 7 skipped | 427 ✓ |
| `admin` | **60 passed** | 57 → +3, the new guard ✓ |
| `dossier-app-mcp` | 255 passed, 1 skipped | 255 ✓ |

`grep -c 'had an error'` over the whole gate log: **0**.
`git diff --stat <base> -- packages/mcp`: empty. `pnpm-lock.yaml`: unchanged.

### One thing the fix immediately caught

The first build after the change exited **1** — on a genuine `TS2345` in the new
test file (`noUncheckedIndexedAccess` on a regex capture group). Fixed, and worth
recording for two reasons: it is direct evidence for §3's claim that `next build`
type-checks and exits non-zero on a real error, and it is the brief's thesis
demonstrated within the hour — the first real error to appear in that output was
visible precisely because the false one had stopped being printed.

### Deferred children

| Child | Reason |
|---|---|
| The other four import traces (`#1`, `#4`, `#5`, and the Node `#3`) | Node-runtime and legitimate. `verify/route.ts` declares `export const runtime = 'nodejs'`; the Server Components are Node by definition. Changing correct code to shorten a reachability listing is not a fix. |
| A repo-wide guard for other Edge entries | `apps/admin` has exactly one Edge entry today (instrumentation; `proxy.ts` builds to the Node runtime in Next 16 — `.next/server/middleware.js` uses the Node turbopack runtime and the top-level `middleware-manifest.json` is empty). A generalised walker belongs with the second Edge entry, not before it. |
| Upstreaming the label to Next | `Ecmascript file had an error` printing above a warning is a Turbopack defect. Reporting it is worth doing and is not this repo's code. |
