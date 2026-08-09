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

Seven, all in `apps/api`, all optional by code shape — which is precisely why the
brief's warning matters. A tool that reported these seven as *required and
missing* would be wrong seven times in its first run.

| Key | Read at | Class | Default |
|---|---|---|---|
| `WEB_INTERNAL_URL` | `budgets/budget.notifier.ts:57` | optional | guarded; warns and returns `unconfigured` |
| `INTERNAL_NOTIFY_SECRET` | `budgets/budget.notifier.ts:58` | optional | guarded; warns and returns `unconfigured` |
| `PORT` | `main.ts:33` | optional | `3101` |
| `PAIRING_ISSUE_LIMIT` | `pairing/pairing.controller.ts:37` | optional | `30` |
| `PAIRING_REDEEM_LIMIT` | `pairing/pairing.controller.ts:38` | optional | `60` |
| `ACCOUNT_TIME_ZONE` | `budgets/budget.notifier.ts:146` | optional | `UTC` |
| `APNS_HOST` | `push/apns.client.ts:301` | optional | Apple's own hosts |

All seven are documented in `apps/api/.env.example` as part of this item, each
with its default and what changes if it is set. **No code changes.** The two the
brief names are the first two rows; the other five are the same defect the same
scan found, and leaving them undocumented while the guard that finds them ships
green is not an option — the gate would fail on day one.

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
- **A9** The seven keys in §5 are declared in `apps/api/.env.example`, with no
  code change and no behaviour change.
- **A10** `packages/mcp` has zero diff lines.

## 7. Acceptance evidence

| AC | Evidence |
|---|---|
| A1–A5, A7, A8 | unit — `apps/web/lib/env-completeness.test.ts`, fixtures per rule plus the live repo sweep |
| A6 | the test runs in `pnpm gate` via `apps/web`'s vitest, as `env-example.test.ts` does |
| A9 | the repo sweep passes, which it cannot do while any of the seven is undeclared |
| A10 | `git diff --stat ai/monorepo-and-design-contract -- packages/mcp` empty |

## 8. Deferred children discovered

1. **The reverse direction — declared and never read.** `apps/web/.env.example`
   declares `ANTHROPIC_API_KEY`, `OP_ACCOUNT` and `OP_VAULT`, and no
   `process.env` read in this repo names any of them. All three are real:
   `ANTHROPIC_API_KEY` is read inside the AI SDK, and the other two by
   `scripts/env-pull.sh`, which is shell. A declared-never-read check therefore
   needs to see through a dependency and across languages, and a naive one would
   fail on all three on its first run. Genuinely a different tool; not attempted
   here.
2. **Shell and Swift env reads are not swept.** `scripts/*.sh`, the fastlane
   files and `apps/macos` / `apps/ios` read environment this sweep cannot see.
   The two fastlane `.env.example` files are in the declaration set and own no
   JS source, so they are inert today.
3. **`APNS_HOST` is a test hook living in deployed source.** Its own comment says
   it is "NOT a production switch", yet it sits in `apps/api/src/push/` where any
   deployment reads it. Documenting it is correct; whether a test-only override
   belongs in shipped code is a separate call and is not made here.
