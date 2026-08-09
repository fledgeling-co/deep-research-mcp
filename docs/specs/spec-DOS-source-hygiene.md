# spec-DOS-source-hygiene — four small things, each found in passing

**Surface:** api · tooling · **Priority:** P2 · **Status:** Delivered
**Brief:** `docs/features-to-triage/DOS-source-hygiene.md`
**Parents:** `spec-DOS-env-completeness` (§8.1, §8.2, §8.3),
`spec-DOS-notice-durability` (§8.3)

## 1. What the four items had in common

Each was found by a feature that tripped over it and correctly declined to fix
it. None is large. Three of the four are the same defect wearing different
clothes: **a claim in the source that nothing checks.**

- A comment saying `APNS_HOST` is "NOT a production switch", beside code that
  read it in every deployment.
- A schema asking Mongoose for an `id` virtual it did not want, and getting away
  with it because of how one version resolves the collision.
- An `.env.example` — the file BP §13 calls the canonical list of what a
  deployment needs — carrying five keys the app it documents stopped reading two
  features ago.
- A guard that swept TypeScript and reported the repo clean, while two Ruby
  files demanded four values nothing checked.

## 2. `APNS_HOST`: gone, not gated

The brief's bar was "unreachable in a production build, **or gone**. Say which
and why." It is **gone**: `readConfig` no longer reads the environment for a
host at all, and derives it from the sandbox/production choice alone.

Why gone rather than gated behind `NODE_ENV`. The exposure was not that a test
value might leak into production — it was that **a deployment could redirect the
push client**. Every device token and every notification payload for the whole
fleet, sent to a host of the operator's choosing, by one config line, with no
code change and nothing in a diff to review. A gate on `NODE_ENV` leaves that
switch in place and adds a condition to it; deleting the read removes the switch.

The suite still needs a local HTTP/2 server, so the override became
`useTestHost()`, an in-code seam beside the `reset()` seam that was already
there. It is unreachable from configuration — reaching it takes code inside the
process that names the method — and it **throws under `NODE_ENV=production`**, so
the property survives a future caller who does name it. That is a control; the
comment it replaces was a description.

`apps/api/.env.example` loses the key. That deletion is checked by §4 below,
which is the interlock worth noticing: retiring a hook and leaving it documented
now fails the gate.

## 3. `deviceSchema`: `{ id: false }`

`deviceSchema` declares an `id` path — the device id, agreed with the pairing
port and with five clients, and not renameable — while leaving `options.id`
true, which asks Mongoose for its default `id` virtual on the same name.
`run.schemas.ts` resolved exactly this collision with `{ id: false }` and
recorded in its own docblock that this schema had not.

**Visible behaviour does not change on Mongoose 9.9.1**, measured rather than
assumed: a declared path already wins, and `doc.id`, `toObject({virtuals:true})`
and `toJSON()` all return the device id either way. That is the argument for
doing it rather than against: the schema was asking for something it did not
want and was saved by an implementation detail of one version.

## 4. The lint: two directions, one tool, one report

`env-example-lint.mjs` fails on a key declared **twice**.
`env-completeness-lint.mjs` failed on a key **read and never declared**. Neither
could see the third case: **declared and never read** — dead configuration that
people go on setting.

### 4.1 Why the reverse direction asks a looser question

The forward direction parses the access, because it points at a file and a line
and says *this read* is undocumented; precision is the whole value and a false
positive is a wrong failure.

The reverse direction asks whether a documented value is dead, and precision
about the access form is the wrong tool for it. **Five idioms in this repo read
a key without the key ever appearing beside `process.env`:**

| Idiom | Where |
|---|---|
| `requireEnv('ADMIN_API_SECRET')` | `apps/admin/lib/api-admin.ts` |
| `const CLOUD_URL_VAR = 'DOSSIER_CLOUD_URL'` then `env[CLOUD_URL_VAR]` | `packages/app-mcp/src/config.ts` |
| `config.get<string>('PAIRING_HMAC_SECRET')` | `apps/api/src/pairing/pairing.secrets.ts` |
| ``process.env[`STRIPE_PRICE_${planId.toUpperCase()}`]`` | `apps/api/src/billing/billing.adapters.ts` |
| the provider SDK reading its own key | `ANTHROPIC_API_KEY`, `BLOB_READ_WRITE_TOKEN` |

A parser that understood four of those would confidently report the fifth key as
dead and invite someone to delete a value a deploy needs. So the test is whether
the key's **name** occurs anywhere in the app's deployment-surface source. The
asymmetry is deliberate and stated in the code: a false negative here costs a
stale line in a file, a false positive costs a production outage.

### 4.2 Two rules that make it work

**App-scoped, not repo-wide.** The defect this direction exists for is a key
stranded in the *wrong app's* file, and those keys ARE read — by another app. A
repo-wide "is it read anywhere" check calls all five stranded APNs keys fine.
Ownership is therefore asymmetric between the directions, which is stated in
`appScopeOf`: a **read** must be documented in the nearest `.env.example` above
it (where a deployer of that unit will look); a **declaration** is alive if
anything in the same app refers to it (`DEVELOPMENT_TEAM`, declared in
`apps/macos/fastlane/.env.example` and read by `apps/macos/scripts/sign.sh`, is
not dead).

**Test fixtures are not evidence.** This guard demonstrated the need on itself:
`env-completeness.test.ts` names `APNS_KEY_ID` in a fixture, and counting that
would have let the guard's own suite certify as live one of the exact stranded
keys the guard exists to find.

### 4.3 The exemption lives in the file, not in the script

A key nothing names can still be legitimate. It says so in a
`# consumed-by: …` comment in the `.env.example`, next to the key, where the
deployer filling the value in is already looking. An exemption list inside the
script would tell the guard why a key is alive and tell that person nothing, and
would rot the first time the key moved.

A note covers the uninterrupted **run** of keys beneath it, because that is how
these files are written — one comment block, then the group it describes.
`STRIPE_PRICE_MONTHLY / _QUARTERLY / _ANNUAL` are three lines under one
explanation, and demanding a comment between each is the lint dictating prose. A
blank line or a new comment block ends the run.

## 5. Shell, Swift and Ruby are swept

Not out of scope, and not silently TypeScript-only. Each language gets its own
reader and its own classifier, because "is this required" is a different question
in each: `${X:?msg}` aborts, `ENV.fetch("X")` raises, `ENV["X"]` is nil.

| Language | Reads found | What it changed |
|---|---|---|
| TypeScript / JS | 165 | unchanged |
| Ruby (fastlane) | 9 | the two `fastlane/.env.example` files were **inert** — they owned no JS source. They are now checked in both directions. |
| Swift | 11 | `PATH`/`HOME` are platform; the rest are in `Tests/`. Only `ProcessProbing.swift` names a key in shipped code, and it is `PATH`. |
| Shell | 1 | `DEVELOPMENT_TEAM` in `apps/macos/scripts/sign.sh` |

Three judgements the readers had to get right:

1. **Shell has one namespace for locals and environment.** A read is a reference
   the script never assigns; an assignment is a statement that *starts* with
   `NAME=` and is **never a continued line** — `sign.sh`'s
   `DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM"` is an `xcodebuild` argument, and read
   as an assignment it hides the one genuine requirement that file has.
2. **A Swift subscript being assigned is not a read.** `apps/macos` builds the
   environment it hands a child process — `environment["DOSSIER_CLOUD_URL"] =
   settings.cloudURL`. Those are values this app *supplies*; demanding it
   document them as its own requirements is backwards.
3. **Swift capitalises.** `NON_DEPLOYED_SEGMENTS` matched `tests` and not
   `Tests`, so `apps/macos/Tests/` was demanding an `.env.example` for provider
   keys a unit test invents. Segment matching is now case-insensitive.

`apps/macos/scripts/sign.sh` remains excluded from the forward direction as
non-deployed (a build script is not a deployment), and its value is documented
in `apps/macos/fastlane/.env.example` regardless — which the reverse direction's
app scope now confirms rather than assumes.

## 6. The fourteen findings, each adjudicated

The reverse sweep's first run. Nothing was suppressed to make it pass.

| Keys | App | Verdict |
|---|---|---|
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY_B64`, `APNS_BUNDLE_ID`, `APNS_ENVIRONMENT` | web | **deleted** — `DOS-push-transport` moved that client to `apps/api`, and `budget-notices.ts` records `lib/push.ts` and the token registry as deleted. All five are documented in `apps/api/.env.example`. |
| `STRIPE_PRICE_QUARTERLY`, `STRIPE_PRICE_ANNUAL` | api | consumed-by: the name is built from the plan id |
| `ANTHROPIC_API_KEY` | web | consumed-by: `@ai-sdk/anthropic` |
| `OP_ACCOUNT`, `OP_VAULT` | web | consumed-by: `scripts/env-pull.sh`, which greps them out of the file rather than the environment — no process holds them |
| `SENTRY_AUTH_TOKEN` | web | consumed-by: `@sentry/nextjs` at build time |
| `BLOB_READ_WRITE_TOKEN` | web | consumed-by: `@vercel/blob` |
| `DOSSIER_CLOUD_URL`, `DOSSIER_DEVICE_CREDENTIAL` | web | consumed-by: `dossier-app-mcp`'s `loadConfig(process.env)` |

`spec-DOS-env-completeness` §8.1 predicted the five stranded keys and declined to
delete them, because "deleting keys from a deployed app's canonical env list has
consequences that belong to whoever owns that deploy." That call is inherited
rather than reversed: the keys were already documented in the app that reads
them, so the deletion removes a duplicate that pointed at the wrong deploy, and
the guard that made the removal necessary is the one that also proves nothing in
`apps/web` was left needing them.

## 7. `pnpm gate` runs the test task

`CLAUDE.md`: "`pnpm gate` at the root runs typecheck, lint, test and build." The
script ran three of the four. Both env guards live in `apps/web`'s vitest, so
the tool this item builds did not in fact run in the gate people are told to run
— only in `gate:all`. One word, and the documented contract is true. That is the
brief's "all of it runs in the gate."

## 8. Acceptance criteria

- **A1** `APNS_HOST` is read by no deployed source; setting it redirects nothing.
- **A2** The suite reaches a local server through an in-code seam that refuses
  under `NODE_ENV=production`.
- **A3** `deviceSchema` declares `{ id: false }`, and the declared device id
  survives hydration, `toObject({virtuals:true})` and `toJSON()`.
- **A4** One tool reports both directions and exits non-zero on either.
- **A5** A declared key nothing in its app refers to fails, naming the file, the
  line and what to do.
- **A6** Liveness accepts any mention, not only a `process.env` access, and is
  scoped to the app so a read in another app does not keep a key alive.
- **A7** A test or fixture mention is not evidence.
- **A8** `# consumed-by:` exempts a key, covers the run of keys under one comment
  block, and stops at a blank line or a new block.
- **A9** Shell, Swift and Ruby reads are swept and classified; a Swift subscript
  being assigned is not a read; a shell continued line is not an assignment.
- **A10** The repo passes both directions, and it runs in `pnpm gate`.
- **A11** `packages/mcp` has zero diff lines.

## 9. Acceptance evidence

| AC | Evidence |
|---|---|
| A1, A2 | `apps/api/src/push/apns.client.spec.ts` — "the host" describe, 2 cases; 69 tests in that file pass |
| A3 | `apps/api/src/persistence/schemas.spec.ts`, 5 cases, no `mongod` needed |
| A4–A9 | `apps/web/lib/env-completeness.test.ts`, 47 cases (was 29) |
| A10 | `node scripts/env-completeness-lint.mjs .` → `No undocumented env vars and none declared unread. 278 env read(s) … in TypeScript, shell, Swift and Ruby`; `pnpm gate --force` → `24 successful, 24 total`, `Cached: 0 cached` |
| A11 | `git diff --stat ai/monorepo-and-design-contract -- packages/mcp` → empty, 0 lines |

## 10. Slices

Five, each committed as it went green.

| Slice | What landed |
|---|---|
| 1 | `APNS_HOST` retired; `useTestHost()`; the `host` getter; the key deleted from `apps/api/.env.example` |
| 2 | `deviceSchema` `{ id: false }` and `schemas.spec.ts` |
| 3 | shell, Swift and Ruby readers and classifiers; case-insensitive test segments |
| 4 | the reverse direction, the `consumed-by:` marker, and the fourteen adjudications |
| 5 | `pnpm gate` runs `test` |

## 11. Deferred children

1. **The macOS Fastfile does not pass `DEVELOPMENT_TEAM` to `build_app`, and the
   iOS one does.** Found while sweeping Ruby: both files read the same four
   values, and only `apps/ios/fastlane/Fastfile` uses `DEVELOPMENT_TEAM` in its
   `xcargs`. Whether that is a defect in the macOS lane or a difference the
   signing setup makes irrelevant is a release question, not an env one.
2. **`process.env` is not the only way this repo reads configuration.** The five
   idioms in §4.1 are read by the reverse direction and invisible to the
   forward one: a key reached only through `requireEnv('X')` or
   `config.get('X')` and documented nowhere would still pass. Closing that means
   teaching the forward sweep those idioms, which is a larger tool than this
   item's remit.
3. **`.json` and `.yaml` are not swept.** `docker-compose.dev.yml`, `vercel.json`
   and the workflow files can carry environment, and neither direction reads
   them. Deliberate — the forward direction would need a notion of which of
   those files is a deployment — and named here rather than left implicit.

## 12. Not verified, and stated

- **`pnpm mcp:gate` was not run.** `packages/mcp` has **0 diff lines** and this
  worktree has no `packages/mcp/node_modules`; installing the engine's own
  dependency tree to prove a package this branch never touched is a large
  unrelated operation. The 0-line diff is the evidence offered instead.
- **`pnpm swift:gate` was not run.** The diff contains no Swift file, no
  `project.yml` and no `Package.swift`; the only relationship this branch has to
  Swift is that a lint now *reads* those files.
- **`external-model-clis: off`** — codex: opted out. Every review pass here was
  in-family.
- **A merge hazard for the orchestrator.** This lint now sweeps shell, Swift and
  Ruby, and fails on a *declared and unread* key. A sibling branch that adds a
  deployed Swift or shell env read, or that lands an `.env.example` key its app
  does not yet name, will fail `pnpm gate` after this merges — correctly, and
  for a reason that is not obviously theirs. The message names the file, the
  line and the two ways out.
