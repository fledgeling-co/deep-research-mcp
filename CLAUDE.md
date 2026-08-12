# CLAUDE.md — Dossier monorepo root

Guidance for Claude Code working at the **repo root**. Inside `packages/mcp` that
package's own `CLAUDE.md` governs and takes precedence — it is the published npm
package and its rules are stricter than these.

## What is here

Two things under one brand.

| Path | What it is |
|---|---|
| `packages/mcp/` | **`dossier-research-mcp`** — the published MCP server. Node + npm, one deployable, no database, `npx dossier-research-mcp`. Read its `CLAUDE.md` before touching it. |
| `packages/app-mcp/` | **`dossier-app-mcp`** — the app-level MCP server: create a run, return the report URL and each MD file, surface errors and budget issues, configurable cloud URL. **Inside** the pnpm workspace, unlike `packages/mcp`, because it depends on `@dossier/contract` for the device, budget and run vocabulary. Publishable — the build bundles the contract rather than depending on it, and the tarball is proved by `src/pack.test.ts`. Released on an `app-mcp-v*.*.*` tag; also hosted in-process by `apps/web` at `/api/mcp` and by `apps/macos` on loopback. |
| `packages/design-tokens/` | The token package: `src/tokens.mjs` is the single source, `tokens.css` is generated, and drift is checked by the gate. |
| `apps/web` `apps/api` `apps/admin` `apps/macos` `apps/ios` | The clients. Free on your own Macs; subscription for cloud. Shells only so far — no product code yet. |
| `design/` | `DESIGN.md` (binding for all UI), the mocks in `design/mocks/html/`, and the icon audit harness. |
| `docs/features-to-triage/` | Product briefs for the client work, starting at `APPS-00`. |

**Two MCP servers, and neither proxies the other.** `dossier-research-mcp`
exposes research primitives and authenticates with provider API keys;
`dossier-app-mcp` exposes app actions and authenticates with a paired device
credential. Installing both is normal. That separation is deliberate: it keeps
cloud-client dependencies and auth out of the engine, which is a single
deployable with no database by design.

`packages/mcp/docs/` holds the **engine's** docs and its own BENCH fleet
(`ORCHESTRATOR.md`, `docs/features-to-triage/BENCH-*`). Root `docs/` holds the
**apps'**. Keep them apart; conflating them is how the BENCH fleet's paths break.

## Two package managers, deliberately

The root is **pnpm + turbo**. `packages/mcp` is **npm**, excluded from the
workspace in `pnpm-workspace.yaml`.

That is not an oversight. `packages/mcp` is the one artifact strangers install:
it has its own lockfile, its own `node_modules`, 2,684 passing tests and a
tag-triggered release workflow that publishes with npm provenance. Converting it
to pnpm buys hoisting and risks that. Run its gate with `npm --prefix
packages/mcp run gate`, or `pnpm mcp:gate` from the root.

Everything else is a normal pnpm workspace: `pnpm gate` at the root runs
typecheck, lint, test and build across `apps/*` and the other `packages/*`.

## Gates, and the seven that lie

Four surfaces, four gates. `pnpm gate:all` runs every one.

| Surface | Command |
|---|---|
| JS workspace | `pnpm gate` — **always with `--force`** |
| Swift (macOS app + dossier-kit) | `pnpm swift:gate` |
| Published engine | `pnpm mcp:gate` |

**`pnpm gate` reports 16/16 successful while replaying a fully cached run.** A
`FULL TURBO` line means nothing was executed, which across a merge proves
nothing at all. Use `--force`.

**`swift test` prints two summaries and one of them is a lie by omission.**
swift-testing reports `Test run with 0 tests in 0 suites passed` because these
suites are XCTest, whose real counts print separately per suite. Reading the tail
of that output shows a green zero. Grep for `Executed [0-9]+ tests`.

`packages/dossier-kit` had 73 tests that no gate ran at all until `swift:gate`
existed — turbo cannot see it (no package.json) and `macos:gate` does not reach
it. Found by the DOS-runners runner, not by the gate.

**A stale Swift object file fails the link, and `rm -rf .build` at the repo root
does not clear it.** There is no `.build` at the root. The SPM build directories
are per-package:

```bash
rm -rf apps/macos/.build packages/dossier-kit/.build packages/typefaces/.build
```

`rm -rf .build` from the root deletes a path that does not exist, exits 0, prints
nothing, and leaves every object file in place — so the "cold" gate you think you
just ran is warm. Measured on this repo, twice.

The failure it hides looks like this: Swift mangles default-argument presence
into a function's full signature, so **adding a defaulted parameter to a
memberwise init makes the old symbol vanish**. Every previously-compiled caller
then fails at *link* time with `Undefined symbols`, naming an init that still
reads correctly in the source. The tell is a link error rather than a compile
error, in a file nobody touched. It has fired four times.

**A vitest suite can be counted twice.** `render.test.ts` imported its fixture
from `./runs.test.js` — a *test* module — and vitest registers the tests of
anything a spec imports, so `runs.test.ts` ran twice and `packages/app-mcp`
reported **241** where the truth was **219**. Found by `DOS-app-mcp-tools`, which
moved the fixture to a non-test module. Import fixtures from `*.fixture.ts`,
never from a sibling spec, and treat a test count that jumps without new tests as
the symptom.

That is a fourth way a gate here lies, and the odd one out among those four:
turbo's replay and swift-testing's green zero both *under*-report work, and this
one *over*-reports it.

**`nest build` reported success on source that does not compile.** All four above
mis-report *work*. This fifth one was worse in kind: it produced a **wrong
artifact and called it good.** `apps/api/nest-cli.json` set `typeCheck: false` on
the SWC builder, so `nest build` printed `Successfully compiled: 199 files` and
exited **0** on source `tsgo` rejected with TS2322 — emitting JavaScript that
called `.toFixed()` on a string. `apps/web` and `apps/admin` both exit 1 on the
same error (`next build` type-checks), so `apps/api` was the only build in the
repo that could hand a deploy a broken artifact under a green light, and the only
exposed path was the one that builds the production image.

Fixed by `DOS-api-build-typecheck`: `build` is now `tsgo --noEmit -p
tsconfig.build.json && nest build`, so a green `build` means the same thing in
all three apps. Two things about that fix are load-bearing and easy to undo:

- It uses **`tsgo`, the same checker as the `typecheck` task** — not
  `nest-cli`'s own `typeCheck: true`, which works but drives nest's bundled
  `tsc`. Two checkers on one question is how this class of defect starts.
- `tsconfig.build.json` exists because `tsconfig.json` reaches into `test/**`
  and `../admin/lib/api-admin.ts`, and **`turbo prune` does not carry root
  configs or out-of-scope apps.** The pruned Docker context holds only
  `apps/api` and `packages/contract` — which is also why `apps/api/Dockerfile`
  now has an explicit `COPY tsconfig.base.json .`. Without it the image build
  fails on a missing extends target, and it *already did*: the contract's own
  `tsc` build was failing there before this item touched anything.

**A diff can be empty because the file is binary.** Git scans the first 8000
bytes for a NUL and, finding one, stops diffing the file — it prints
`Bin 0 -> 7033 bytes` and nothing else, for that commit and every commit after.
`packages/contract/src/label.test.ts` carried a raw `0x00` in a hostile-input
array, so the file was committed as binary and every future review of it would
have shown no changes, whatever changed. Write control characters as escapes
(`'\\u0000'`), never as raw bytes, and treat a `Bin` line on a source file as a
defect rather than a curiosity.

That is the sixth, and it is the only one that hides *code* rather than
mis-reporting a run.

**A green `pnpm gate` says nothing about the browser, and that is on purpose.**
The seventh is not a bug to fix — it is a boundary nobody had written down.
`test:e2e` is not a turbo task, so no `pnpm gate` invocation has ever started a
browser. That is the right call: Playwright here boots a Nest API and a Next dev
server, takes minutes rather than seconds, and needs a live MongoDB and Redis.
Putting it in the workspace gate would make every typecheck depend on two
containers. **The defect was the silence.** `DOS-fleet-link-surface` changed a
response shape, `e2e/fleet-link.spec.ts` still asserted the old
`toEqual({ state: 'linked' })`, and the gate was green over it for the whole
branch — the wrong assertion was found by *reading* the suite.

So the rule, stated rather than implied:

| Question | What answers it |
|---|---|
| Do the units, types, lint and builds hold? | `pnpm gate` |
| Does a browser flow still work? | `pnpm --filter web test:e2e` — **nothing else** |

Run the e2e suite by hand whenever a change touches a route handler, a response
shape, an auth path or a rendered page, and say in the report what it returned.
Two things now make that answer honest rather than optimistic:

- `apps/web/e2e-global-setup.ts` refuses to start when the workspace is unbuilt
  or Mongo or Redis is down, naming the command that fixes it. Previously an
  unbuilt worktree killed the API webServer and Playwright ran **zero** tests —
  a result with no counts in it at all, which is the easiest possible thing to
  misread as nothing being wrong.
- `apps/web/e2e/support/session-guard.ts` fails the run when the browser-session
  lane did not execute. Seventeen cases in `fleet-link.spec.ts` need a signed-in
  browser; when the harness could not sign one in, three freshly-updated
  assertions inside them went unexercised and only the runner's own honesty
  recorded it. **A skip is reported as a skip, never as a pass** — the rule this
  repo already applies to Mongo, now applied to the browser.

Found and closed by `DOS-e2e-worktree-env`, which also established that the
inherited cause was wrong: see `docs/specs/spec-DOS-e2e-worktree-env.md`.

**The generator of a checked value is not covered by the check.** Two of these
came from the same round. `design/icon/build-icons.py` declared the brand red as
`#C43A2B` beside a comment naming the oklch it is not, so every icon carried the
drift while the comment invited the reader to confirm rather than check — and
`design/brand/verify-brand.py` listed that same wrong red in `SANCTIONED_REDS`,
so the checker could not fail on the defect it existed to find. `pnpm gate` now
runs `@dossier/design-tokens:check`, which **re-derives** oklch → sRGB rather
than storing the answer, and asserts the generator, both of DESIGN.md's
statements and `tokens.mjs` agree.

The general rule the six share: **prove an instrument can produce both answers
before believing either.** A predicate that matches nothing and an honest empty
result are the same output. Where a check is cheap, give it a negative control
in the same commit.

**And one that only looked like a seventh.** `admin:build` printed `Ecmascript
file had an error` and exited 0 on every round-7 gate. It is **not** a lying
gate: `Ecmascript file had an error` is a fixed module-analysis group title
inside Turbopack's Rust binary with **no severity variant** — there is no
`had a warning` spelling, so it says `error` for everything, including a
warning. The real severity is on the line above, `Turbopack build encountered 1
warning`, and the emitted Edge chunk was read directly and was correct.

Two discriminators, both cheap, and worth reaching for before assuming the
worst:

- **Read the severity line, not the group title** — and count the diagnostics.
  Turbopack states its own totals.
- **Read the emitted artifact, not the log.** `DOS-api-build-typecheck` and
  `DOS-admin-build-error` are indistinguishable in a log and opposite in kind;
  the only thing that separated them was opening the chunk. One had shipped
  `.toFixed()` on a string; the other had tree-shaken the offending import away
  entirely.

Import traces are a **reachability listing, not a violation list** — four of
that build's five traces were Node-runtime and never a defect. Fixed by
`DOS-admin-build-error` at the cause: `instrumentation.ts` compiles into every
runtime, so it now imports a leaf `lib/admin-config.ts` instead of the auth
module, and `apps/admin/instrumentation.test.ts` walks the import graph to keep
Node-only code out of the Edge entry.

## Design contract

`design/DESIGN.md` is authoritative on pixels and is **derived, not invented** —
ported from `~/Dev/margin/DESIGN.md` and verified against the live Dossier site's
own tokens. The mocks in `design/mocks/html/` are authoritative on behaviour:
which surfaces exist, what states each has, what each control does. Build against
the mock, not against a description of it.

Rules that are easy to break and are checked in review: one proof-red **filled**
moment per viewport; a breached budget is never a filled red bar; no fake
progress percentages; costs are estimate **bands**, never quotes; the dark
terminal block appears only where a run is actually executing; `--info` marks
provenance and never run status.

## Operating rules

- **Think before acting.** State assumptions; if multiple readings exist, present
  them rather than picking silently.
- **Simplicity first; surgical changes.** Minimum change that solves the problem;
  mention unrelated problems instead of fixing them.
- Repo-wide specs live in `packages/mcp/docs/CODING_PRACTICES.md` (CP) and
  `packages/mcp/docs/NEW_PROJECT_BEST_PRACTICES.md` (BP) and apply to app code
  too — the Next.js and NestJS sections that do not apply to the MCP server *do*
  apply here.

## Portfolio manifest

Tracked in `~/Dev/ARMADA.md`. After work that changes status, features, or where
the key docs live, refresh the entry with the `armada-sync` skill
(fledgeling-plugins).
