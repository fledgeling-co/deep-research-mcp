# spec-DOS-env-completeness — catch the secret nobody wrote down

**Status:** In Review
**Surface:** api · web · tooling
**Priority:** P2
**Brief:** `docs/features-to-triage/DOS-env-completeness.md`
**Plan:** `docs/plans/plan-DOS-env-completeness.md`
**Deferred by:** `docs/specs/spec-DOS-env-hygiene.md` §9 item 1
**Source:** raised first at `docs/specs/spec-DOS-auth-billing.md` §9 item 4

---

## 1. What this is

`DOS-env-hygiene` D1 shipped `scripts/env-example-lint.mjs`. It sweeps all seven
`.env.example` files and fails on a key declared **twice**. It cannot see a key
declared **zero** times, and the omission is the more expensive defect: a
duplicate is ambiguous, an omission is invisible. A value that lives only in one
engineer's shell is a deploy that works on one machine.

This adds the other half — a sweep of `process.env` **reads**, reconciled against
the `.env.example` file that owns each read — and documents the seven omissions
it finds.

## 2. Grounding

Reviewed before writing: `CLAUDE.md`, `design/DESIGN.md`, `ORCHESTRATOR.md`,
`design/mocks/html/` (INDEX.md and all six mocks),
`scripts/env-example-lint.mjs` and `apps/web/lib/env-example.test.ts` (the shape
this follows rather than inventing a second one),
`spec-DOS-env-hygiene.md` §3 and §9, `spec-DOS-auth-billing.md` §9 item 4.

**No mock frame is drawn or needed.** This item adds a build-time gate. It has no
user-facing surface — no screen, no state, no control — so the repo's
"draw the mock first" rule has nothing to draw. The `web` surface tag refers to
the test's *location*: it lives in `apps/web/lib/` beside its sibling, because
that app has the gate's fastest unit runner. The rule is honoured by not
inventing a frame for a script, not by skipping a step.

**`packages/mcp` is not swept for reads.** It is off limits to this fleet, it is
the published engine with its own gate and its own env conventions, and a finding
inside it would be a finding this item may not fix. Its `.env.example` stays in
the declaration set — harmless, because §4.3's ownership rule means the engine's
file can never satisfy an app's read.

**`codex: opted out`** — the fleet dispatch sets `external-model-clis: off`, so
the spec, plan and completeness reviews all ran in-family. Carried forward as a
known weakness in the evidence, not as a skipped gate.

---

## 3. The defect

`apps/api/src/budgets/budget.notifier.ts` reads two values that appear in no
`.env.example` in the repo:

```ts
const url = process.env.WEB_INTERNAL_URL;          // :57
const secret = process.env.INTERNAL_NOTIFY_SECRET; // :58
```

Both were found by a human reading the file, which is the argument for the tool.
A scan of the repo finds five more of the same kind — see §5.

---

## 4. The design decision

The whole item turns on one question, and the brief names the failure mode: *"a
tool that demands every optional var be documented as required will be switched
off within a week."*

### 4.1 What the tool checks, and what it deliberately does not

It checks **documentation**, never **presence**. It reads source files and
`.env.example` files; it never looks at `process.env` at runtime and never asks
whether a value is *set*.

That is the whole answer to the brief's warning. `MONGODB_URI` and `REDIS_URL`
are absent by design on the free tier — and both are already documented. The tool
that gets switched off is the one that reports "MONGODB_URI is required and
missing" on a developer's machine where its absence is correct. This one cannot
produce that sentence, because it never inspects an environment.

### 4.2 Required and optional are both documented; the label shapes the message

Every read of an application env var must be declared in the owning
`.env.example`. Optional ones too — an undocumented optional knob is exactly as
invisible as an undocumented required one, and `PORT` defaulting to 3101 is not
something a deployer can discover from a file that does not mention it.

What the classification changes is **what the tool says**:

| Classification | Detected by | Message |
|---|---|---|
| **required** | read with no fallback and no undefined-guard | "read with no fallback — a deploy without it breaks" |
| **optional** | `?? x` / `\|\| x` on the read, or an undefined/falsy guard on the binding within 6 lines | "optional, defaults to `x` — declare it so a deployer knows the knob exists" |

Both fail the gate. Neither ever calls an optional var required. The tool prints
the default it found, which turns documenting it into a ten-second edit rather
than a research task — and that, not leniency, is what keeps it switched on.

**The classification is a hint; the verdict is exact.** Declared-or-not is
decided by parsing, and cannot be wrong. Required-vs-optional is a heuristic over
source text, and a misread produces a slightly-wrong sentence in a message —
never a wrong pass or a wrong fail. That asymmetry is deliberate and is why a
heuristic is acceptable here at all.

### 4.3 Ownership: the nearest `.env.example`, not any of them

A read at `apps/api/src/**` must be declared in `apps/api/.env.example` — the
nearest `.env.example` at or above the file. A key documented in `apps/web`'s
file does not help `apps/api`'s deploy, and a global "declared somewhere" check
would have called `INTERNAL_BILLING_SECRET` satisfied while the api's own file
was missing it.

A read from a directory with no `.env.example` ancestor is reported as unowned
and fails, rather than passing for lack of anywhere to look.

### 4.4 What is out of the deployment surface

Two exclusions, both because `.env.example` documents what a **deployment**
needs:

- **Platform-provided values** — `NODE_ENV`, `CI`, `PATH`, `NEXT_RUNTIME`,
  `VERCEL*`, `npm_*`. The runtime sets these. A `.env.example` listing `PATH`
  is noise, and noise is how a guard gets ignored.
- **Non-deployed sources** — `*.test.*`, `*.spec.*`, `e2e/`, `test/`,
  `__tests__/`, `*.config.*`, `scripts/`. A test harness knob (`E2E_API_PORT`,
  `DOSSIER_MONGO_TEST_URI`) is not deployed environment.

Both exclusions are **counted and printed**, never silent — a guard that quietly
drops 13 of 20 findings is a guard nobody can audit.

### 4.5 Skips, for the reason the sibling states

`.claude/` and `.worktrees/` hold entire additional checkouts during a fleet run.
Walking them would lint other agents' in-progress edits and make the gate's
result depend on who else is working. The skip list is shared with the sibling
rather than copied.

---

## 5. The omissions found

The brief named two. The sweep finds **fourteen**, every one verified against
source before it was believed, and every one **optional by code shape** — which
is exactly why the brief's warning matters. A tool that reported these as
*required and missing* would have been wrong fourteen times in its first run and
switched off by the end of the week.

Eight of the fourteen are visible only because ownership resolves to the
**nearest** `.env.example` (§4.3). A global "declared somewhere in the repo"
check — which is what the first pass at this did — calls all eight clean.

**`apps/api/.env.example`, 13 keys**

| Key | Read at `apps/api/src/` | Shape | §4.3 only |
|---|---|---|---|
| `WEB_INTERNAL_URL` | `budgets/budget.notifier.ts:57` | guarded; warns, returns `unconfigured` | |
| `INTERNAL_NOTIFY_SECRET` | `budgets/budget.notifier.ts:58` | guarded; warns, returns `unconfigured` | |
| `ACCOUNT_TIME_ZONE` | `budgets/budget.notifier.ts:146` | defaults to `'UTC'` | |
| `PORT` | `main.ts:33` | defaults to `3101` | |
| `PAIRING_ISSUE_LIMIT` | `pairing/pairing.controller.ts:37` | defaults to `30` | |
| `PAIRING_REDEEM_LIMIT` | `pairing/pairing.controller.ts:38` | defaults to `60` | |
| `AI_GATEWAY_API_KEY` | `ai.ts:17` | alternative to `VERCEL_OIDC_TOKEN` | ✓ |
| `APNS_KEY_ID` | `push/apns.client.ts:279` | guarded; push off, not broken | ✓ |
| `APNS_TEAM_ID` | `push/apns.client.ts:280` | guarded | ✓ |
| `APNS_BUNDLE_ID` | `push/apns.client.ts:281` | guarded | ✓ |
| `APNS_PRIVATE_KEY_B64` | `push/apns.client.ts:282` | guarded | ✓ |
| `APNS_ENVIRONMENT` | `push/apns.client.ts:290` | compared to a literal; else sandbox | ✓ |
| `APNS_HOST` | `push/apns.client.ts:301` | wrapped `??`; Apple's own hosts | ✓ |

**`apps/web/.env.example`, 1 key**

| Key | Read at | Shape | §4.3 only |
|---|---|---|---|
| `INTERNAL_NOTIFY_SECRET` | `apps/web/lib/budget-notices.ts:61` | guarded; the route rejects every notice | ✓ |

That last row is the finding worth reading twice. The brief describes
`INTERNAL_NOTIFY_SECRET` as "read by `apps/api`". It is read by **both** sides of
that hop — `apps/api` signs with it, `apps/web` verifies with it, it must hold
the same value in two separate deployments, and it was documented in neither.

All fourteen are documented in this item. **No code changes**: the diff is
`.env.example` prose plus the guard and its test.

`apps/api/.env.example`'s header is amended in the same change. It claimed every
value in it was "REQUIRED in production" — true of the eight secrets it held,
false of the knobs added here. A canonical list that mis-states which of its own
entries are required is a version of the defect this item exists to close.

---

## 6. AC

- **A1** A sweep finds every `process.env.KEY` read (dot and bracket form) in the
  repo's JS/TS sources, excluding `packages/mcp` and the skip list.
- **A2** Each read is reconciled against the **nearest** `.env.example` at or
  above it; a read whose owner does not declare it fails, naming the key, the
  file:line, the owning `.env.example`, and its classification.
- **A3** Each read is classified required or optional from its code shape, and an
  optional read is never described as required. The message carries the default.
- **A4** Platform vars and non-deployed sources are excluded, and both counts are
  reported rather than dropped silently.
- **A5** A read from a directory with no `.env.example` ancestor fails as
  unowned.
- **A6** The guard runs in the gate, the way its sibling does: one implementation
  at `scripts/`, a CLI over it, and a test that runs it across the whole repo.
- **A7** The CLI exits non-zero on a finding and zero on a clean sweep.
- **A8** `.claude/` and `.worktrees/` are never descended into.
- **A9** The fourteen keys in §5 are declared in the `.env.example` that owns
  each, with no code change and no behaviour change.
- **A10** `packages/mcp` has zero diff lines.

## 7. Acceptance evidence

| AC | Evidence |
|---|---|
| A1–A5, A7, A8 | unit — `apps/web/lib/env-completeness.test.ts`, 29 cases: a fixture repo per rule, plus the live sweep |
| A6 | the test runs in `pnpm gate` via `apps/web`'s vitest, as `env-example.test.ts` does — `turbo run … test --force` → `24 successful, 0 cached` |
| A9 | `node scripts/env-completeness-lint.mjs .` → `No undocumented env vars`, which it cannot say while any of the fourteen is undeclared |
| A10 | `git diff --stat ai/monorepo-and-design-contract -- packages/mcp` empty |

## 8. Deferred children discovered

1. **The reverse direction — declared and never read — and it has already
   happened.** `apps/web/.env.example` declares `APNS_KEY_ID`, `APNS_TEAM_ID`,
   `APNS_BUNDLE_ID`, `APNS_PRIVATE_KEY_B64` and `APNS_ENVIRONMENT`, and **no code
   in `apps/web` reads any of them**. `DOS-push-transport` moved the push client
   out of `apps/web` and into `apps/api/src/push/` — `budget.notifier.ts`'s own
   docblock records the move — and the env documentation did not follow. Five
   keys are stranded in the wrong app's file, telling a deployer to set values
   that process will never read.

   Not fixed here: this item's brief is read-never-documented, and deleting keys
   from a deployed app's canonical env list has consequences that belong to
   whoever owns that deploy. Documented in `apps/api` as the correct home; the
   stale copies are left in place and named here.

   The check itself is genuinely a different tool. `apps/web/.env.example` also
   declares `ANTHROPIC_API_KEY`, `OP_ACCOUNT`, `OP_VAULT`, `SENTRY_AUTH_TOKEN`
   and `BLOB_READ_WRITE_TOKEN`, and all five are real — read inside an SDK, or by
   `scripts/env-pull.sh`, which is shell. A naive reverse check fails on all five
   on its first run, so it needs to see through a dependency and across
   languages.

2. **Shell and Swift env reads are not swept.** `scripts/*.sh`, the two fastlane
   files and `apps/macos` / `apps/ios` read environment this sweep cannot see.
   The fastlane `.env.example` files are in the declaration set and own no JS
   source, so they are inert today.

3. **`APNS_HOST` is a test hook living in deployed source.** Its own comment says
   it is "NOT a production switch", yet it sits in `apps/api/src/push/` where any
   deployment reads it. Documenting it is correct; whether a test-only override
   belongs in shipped code is a separate call and is not made here.

4. **`apps/api/dist/` is checked into the working tree.** A stale compiled copy
   of `src/`, holding its own `process.env` reads. `dist` is in the shared skip
   list so no guard double-counts it, and a test asserts that. Whether it should
   be in the tree at all is not this item's call.

---

## Progress

Four commits, one per slice, each committed as it went green.

| AC | How it was proved |
|---|---|
| A1 | `findSourceFiles` over a fixture with `.claude/`, `.worktrees/`, `node_modules/`, `dist/` and `packages/mcp/` — returns only the one real source file |
| A2 | three fixture cases: documented-by-owner passes, documented-only-by-a-sibling-app fails, nearest-wins over an ancestor |
| A3 | eight classification cases, including the two shapes a first pass got wrong (a wrapped `??`, a comparison against a literal) and one asserting an optional message contains neither "required" nor "breaks" |
| A4 | platform and non-deployed counts asserted exactly (4 and 4) on a fixture; whole-word harness matching proved by `latest-run.ts` surviving beside `mongo.test-harness.ts` |
| A5 | a read under a package with no `.env.example` → `reason: 'unowned'` |
| A6 | `pnpm exec turbo run lint typecheck build test --force` → `Tasks: 24 successful, 24 total` / `Cached: 0 cached, 24 total` |
| A7 | the CLI over two fixtures → exit 1 naming the key, exit 0 reporting both exclusion counts |
| A8 | the fixture at A1 contains `.claude/` and `.worktrees/` checkouts; neither appears in the sweep |
| A9 | `node scripts/env-completeness-lint.mjs .` → `No undocumented env vars. 251 process.env read(s) across 7 .env.example scope(s)` |
| A10 | `git diff --stat` vs the fleet tip over `packages/mcp` — empty |

**Self-check worth recording.** Adding the test file moved the sweep from 208
reads to 251. All 43 of the difference are the test's own fixture strings, all 43
classified out of the deployment surface, and zero leaked into findings — the
guard swept itself and got it right.

**`codex: opted out`** — `external-model-clis: off`. Spec, plan and completeness
reviews ran in-family.
