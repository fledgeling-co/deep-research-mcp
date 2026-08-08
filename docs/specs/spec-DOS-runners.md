# spec-DOS-runners — the runner abstraction and skill install

**Status:** In review · **Brief:** `docs/features-to-triage/DOS-runners.md`
**Surface:** macOS · native, logic-only · **Priority:** P0
**Branch:** `feature/DOS-runners` · **Base:** `ai/monorepo-and-design-contract`

---

## 1. What this is

One seam behind which any of six runners executes a research job, the detection
that decides which of them can run at all, the routing that picks one, and the
`/dossier-report` skill install that means whichever one is picked already knows
how to do the job.

The six, exactly as the macOS mock's runner picker lists them:

| Runner | Model line in the mock | Kind |
|---|---|---|
| Claude | `claude-opus-5 · effort high` | subprocess |
| Claude | `claude-sonnet-5 · effort high` | subprocess |
| Codex | `gpt-5.6-terra · effort high` | subprocess |
| Cursor | `grok-4.5 · effort high` | subprocess |
| Vercel AI SDK | `your Vercel key · no CLI needed` | hosted SDK |
| eve harness | `vercel eve` | subprocess |

## 2. Two rules inherited, not re-derived

The brief is explicit that both come from the engine. Both were read out of
`packages/mcp/src/local/cli.ts` and `packages/mcp/src/providers/registry.ts`
rather than reasoned about again, and the wording below is the engine's.

**A binary's name on PATH is not its identity.** From `cli.ts`:

> Two binaries called `agent` and two called `grok` are in circulation. xAI's
> installer drops `agent` into `~/.grok/bin`; Cursor's drops one into
> `~/.local/bin`; a third-party npm package claims `grok` and is not xAI's.
> […] And identity is not always confirmable. Cursor's agent reports its version
> as `2026.07.17-3e2a980` — a date and a hash, with nothing naming the product in
> it. So `ambiguous` is a real state here rather than a hedge: a binary that
> resolves but cannot prove what it is gets reported as such and is never run.

So identity is `version-string match` **OR** `install-path provenance`, and
neither means ambiguous. Two details of the engine's implementation are load-
bearing and are carried across verbatim:

- **Path hints match the binary's resolved *directory*, never the whole path.**
  Matching the full path lets a hint of `claude` be satisfied by the binary being
  *named* `claude`, which is the one thing already known and proves nothing.
- **A probe timeout is not the same finding as a wrong answer.** Both leave the
  runner unusable, but a timeout under load says "re-check when the machine is
  quiet", not "your install is broken".

**A subscription already paid for beats a metered API balance.** From
`registry.ts`:

> The documented tie-break order is capability, then billing, then cost, then
> dated accuracy as weak evidence, then diversity.

## 3. Scope boundary

**In:** runner identity, availability, routing, the execution seam as a *value*,
the pre-spend re-check, the skill installer, the runner picker component, and the
Settings skill-install row the shell left a marked seam for.

**Out, and owned elsewhere:**

- Actually spawning a process and streaming its output — `DOS-run-lifecycle`.
  This feature produces a `RunnerExecution` describing exactly what would be run;
  nothing here calls `Process.run()` on a runner.
- The dark terminal block. `RunSurfaceToken` has a private initialiser and this
  module vends no factory, so this feature structurally cannot paint it.
- The "New research" screen that hosts the picker — `DOS-run-lifecycle` per
  `SectionCatalog.ownedBy`. The picker is built here as a component it composes.
- Provider API keys and budgets — `DOS-keys-budgets`, running concurrently.
  The one key this feature reads about is the *Vercel* key, and it reads only
  whether one is set, through a protocol it declares and does not implement.

## 4. Where the code lives, and why not the two other candidates

`apps/macos/Sources/DossierRunners/`, a new SPM target in the existing
`apps/macos/Package.swift`, with `Tests/DossierRunnersTests/`.

- **Not `packages/dossier-kit`.** That package is platform-neutral
  (`.macOS(.v14), .iOS(.v17)`) and this code is not: `Process`, `PATH` and the
  skill install are macOS-only. More decisively, `packages/dossier-kit` has no
  `package.json`, so turbo cannot see it and `pnpm gate` does not run it — its
  Swift tests are currently ungated (recorded in §12 as a finding, not fixed
  here). Putting binary-probing code somewhere no gate reaches is the wrong
  trade.
- **Not `AppCore`.** AppCore is the shell, and the shell's defining property is
  that it executes nothing. A target that resolves binaries does not belong
  inside the module whose boundary tests assert it cannot touch the run store.

Being an SPM target of `apps/macos` means `pnpm macos:gate` compiles and tests it
with no new gate wiring.

## 5. Availability — four states, and the reason is the payload

The engine's four states are adopted unchanged: `absent`, `ambiguous`,
`presentUnauthed`, `ready`. They map onto the shell's existing
`RunnerAvailability` from `AppCore/Design/DesignRules.swift`, whose `unavailable`
case **requires** a reason — so a disabled runner cannot be rendered silently.

The mock's own words are the reasons, and they are not invented here:

| State | Chip in the mock | Selectable |
|---|---|---|
| `ready` | `Signed in` / `Key set` | yes |
| `presentUnauthed` | `Not signed in` | no |
| `absent` | `Not installed` | no |
| `ambiguous` | `Cannot be identified` | **no, ever** |

`ambiguous` is the state the acceptance sketch turns on. A binary in that state
is never invoked, and the picker row states why: several vendors ship a binary
with this name and this one did not prove which it is.

## 6. The seam

```swift
public enum RunnerExecution: Sendable, Equatable {
    case subprocess(RunnerInvocation)   // executable URL + argv + environment
    case hostedSDK(HostedSDKPlan)       // the AI SDK path: no argv exists
}
```

Two shapes rather than one, because pretending the Vercel AI SDK has an argv
would be a lie the type system then propagates. The mock already says as much on
that row: *"your Vercel key · no CLI needed"*.

An execution is a **value**, produced and returned. That is what makes the argv
of every runner assertable in `swift test` with no subprocess, and it is the same
indirection the shell uses for intents: describe the action, let the layer that
owns execution perform it.

Three properties the type enforces:

- `RunnerInvocation` holds a resolved `executableURL` and an `arguments` array.
  There is no string-command initialiser and no shell. CP §4 (Injection): *"use
  `execFile` / `execFileSync` with an argument array. Never `exec` / `execSync`
  with interpolated user input."*
- The environment is an explicit allowlist plus explicit removals, not the
  inherited environment. `ANTHROPIC_API_KEY` is **unset** for the Claude runner,
  because the engine records that it outranks the subscription and silently
  converts every call to per-token billing — the exact opposite of the billing
  rule this feature exists to honour.
- Model and effort are placed by the runner, not composed by the caller. The
  engine records why: `codex exec` is a subcommand, so its `-m` must follow it,
  while the others take their flag before the prompt.

## 7. Routing

`RunnerRouter.choose(among:for:)` applies capability → billing → cost, and
returns the choice *with its reason* plus every rejected runner and why it was
rejected. A router that returns only a winner cannot be shown in a UI that has to
state why the others are unavailable.

Billing is a three-value fact, never a guess: `subscription`, `metered`,
`unconfirmed`. The engine's discipline on this is quoted in the source —
*"Every coverage claim below is dated and sourced, or it is not made"* — and a
runner whose coverage is unconfirmed does not get counted as a subscription when
ranking, because getting it wrong costs somebody real money.

## 8. Skill install

Source: `~/Dev/fledgeling-plugins/plugins/dossier-report/skills/dossier-report/`
(11 files, 140K — `SKILL.md`, `references/`, `scripts/`). The path is
configuration, not a constant compiled in.

Targets, **measured on disk rather than assumed**:

| CLI | Directory | Verified |
|---|---|---|
| Claude | `~/.claude/skills/dossier-report/` | exists, holds one dir per skill |
| Codex | `~/.codex/skills/dossier-report/` | exists, holds `intent-layer` |
| Cursor | `~/.cursor/skills/dossier-report/` | exists, holds `intent-layer` |

`~/.cursor/skills-cursor/` is Cursor's own bundled set and is never written to.

**Installed state is a digest, not a timestamp.** A SHA-256 over the sorted
`(relative path, bytes)` set of the source, recorded in a
`.dossier-install.json` manifest beside the installed copy. Five states:

- `absent` — nothing there.
- `current` — manifest digest equals the source digest.
- `outdated` — manifest present, digest differs. This is the mock's
  `Cursor — out of date` chip.
- `linked` — the target is a **symlink**. Found while measuring: entries under
  `~/.claude/skills/` are commonly symlinks into a shared `~/.agents/skills/`
  tree. A symlink resolving to the same source is current by definition and is
  reported as such; one resolving elsewhere is the user's arrangement and is
  never followed and never overwritten.
- `foreign` — files present, no manifest. Someone installed it by hand.

Install is idempotent: `current` and `linked` write nothing. `foreign` refuses
without an explicit overwrite, because the mock's first-run screen makes a
promise this feature has to keep — *"Nothing is installed, signed into, or
changed without asking first."*

Writes are atomic per target: staged into a sibling temporary directory in the
same parent, then swapped, so an interrupted install cannot leave a half-written
skill that reads as installed.

## 9. The pre-spend guard

Acceptance criterion 4 — *"Choosing a runner that becomes unavailable
mid-selection fails before spend"* — is the same shape as `DispatchGuard` in
`packages/dossier-kit`, and CP §6.14 states the general rule: *"Re-check entity
state at process time, not enqueue time."*

`RunnerGuard.decide(...)` re-probes the chosen runner at start time and returns
`.accepted` or `.refused`. The refusal carries the reason, `charged: false`, and
the **alternatives as rows**, matching the dispatch guard's own precedent that
the alternatives are things you can act on rather than a sentence telling you to
go and look.

## 10. Design rules this feature is gated on

Of the nine, this feature owns one outright and must not break three others:

- **Owns: an unavailable runner stays visible and disabled with the reason
  stated.** Enforced by `RunnerAvailability.unavailable(reason:)` requiring a
  reason and by the picker having no code path that filters a row out.
- **Costs are estimate bands, never quotes.** The picker shows a band from
  `CostBand`, which has no exact-value initialiser.
- **One proof-red filled moment per viewport.** The picker declares **zero**. On
  the mock's "New research" screen the single red fill is "Start research", which
  belongs to the host screen; a selected runner row is marked with ink, not red.
- **The dark terminal block only where a run executes.** The picker is paper.

## 11. Assumptions taken at triage

1. **`eve` is a subprocess runner.** The mock shows it with an installed/not-
   installed chip, which is a statement about a binary on disk. Modelled as a
   subprocess runner with an unconfirmed billing claim.
2. **The two Claude rows are one runner at two models**, not two runners. They
   share a binary, a sign-in and a subscription; only the model flag differs.
   Availability is therefore computed once and shown twice, which is also what
   stops the picker reporting one signed in and the other not.
3. **Model identity is probed on demand, never at install** (the brief's first
   open question). The engine's own `probeModels` is off by default because it
   *"SPENDS a short model round trip against each of those subscriptions"*. This
   feature inherits that default: detection stays offline, instant and free.
4. **A CLI signed in to a different account than expected is out of scope**
   (the brief's second open question). Detecting it means reading the credential
   to see whose it is, and the engine's probe deliberately never opens an auth
   file — *"opening one to check would mean reading a token to decide whether a
   token exists."* Recorded as a deferred child rather than guessed at.

## 12. Testing, and a finding

Every rule above is asserted in `DossierRunnersTests` against values, with no
subprocess and no network: identity resolution over synthetic probe outputs
(including the two real strings the engine records — `grok 0.2.112 (9bbd559437aa)`
and `2026.07.17-3e2a980`), the four availability states, routing precedence, argv
composition per runner, the environment allowlist, the five install states, and
the pre-spend refusal.

**Finding, not fixed here:** `packages/dossier-kit` is invisible to turbo (no
`package.json`) and has no gate script, so the Swift tests DOS-pairing shipped
there run in no gate. Out of scope for this branch and flagged rather than
silently fixed — CP §5, diff-scope discipline.

---

## 13. Contrast verification of the mock change (§5's fourth row)

`#norunner` gained a row, so the mock was re-measured in both schemes with the
theme asserted in the same probe that reports the result.

| Scope | Light | Dark |
|---|---|---|
| Whole mock, base `ai/monorepo-and-design-contract` | 399 nodes, **0** failures, min 4.56 | 399 nodes, **1**, min 3.66 |
| Whole mock, this branch | 405 nodes, **0** failures, min 4.56 | 405 nodes, **1**, min 3.66 |

Six added nodes, zero added failures. The single dark item is the wordmark's
trailing full stop — `oklch(58% 0.17 27)` on dark `--paper-shade` at 3.66 —
which DESIGN.md already records and accepts: *"the fill still holds 3.96 against
dark paper and 3.66 against dark shade, both above the 3:1 non-text floor."*

**Two probe defects found and fixed before the numbers were believed**, both of
them the failure mode DESIGN.md warns about — a check built so it cannot fail.

1. **The oklch artifact, reproduced in my own probe.** Reading
   `getComputedStyle(el).color` returns `oklch(0.62 0.17 27)` verbatim, so
   parsing its digits reads `0.62 / 0.17 / 27` as an RGB triple and turns a
   failing red into a comfortable pass. Found by a **negative control**: the old
   dark `--proof` was injected deliberately, and the probe reported no failure.
   The probe now rasterises through a canvas — painting the colour over white and
   over black to recover alpha — and a colour the canvas rejects is reported as
   unparseable rather than skipped. Re-run against the same injection it reports
   **3.95 on `rgb(217,84,75)`**, which is exactly the value and the colour
   DESIGN.md records for that bug.
2. **A stale-style artifact that manufactured ten false failures.**
   `setAttribute('data-theme', …)` followed immediately by `getComputedStyle` in
   the same synchronous pass on a freshly-loaded page returns the *previous*
   scheme's values for some nodes. It reported ten `.btn-text` elements at 1.95
   in dark, which a single-element probe then contradicted. A warm pass before
   measuring resolves it, and the base branch measures identically — so the
   finding was mine, not the mock's, and was withdrawn rather than filed.

The generalisable rule, which is the one DESIGN.md already states in different
words: assert the theme in the same probe that reports the result, **and prove
the probe can fail before believing a zero.**

---

## 14. Deferred children

Named rather than silently dropped. None is a gap in what the brief asked for;
each is either explicitly out of scope or blocked on evidence this fleet could
not obtain.

| # | Item | Why it is not here |
|---|---|---|
| 1 | A CLI signed in to a **different account than expected** | The brief's second open question. Detecting it means opening a credential file to see whose it is, and the engine's probe deliberately never does — *"opening one to check would mean reading a token to decide whether a token exists."* Needs a design answer before code. |
| 2 | **Codex's effort flag** | Displayed by the mock, not verified against a real install. `effortPlacement` records `.unverified` and sends nothing rather than inventing a flag that dies at argument parsing. This fleet is Anthropic-only, so it could not be measured here. |
| 3 | **eve's identity signature and headless argv** | No eve install was available. The signature guesses no install path and the argv is inferred from its siblings; both are marked, and an unidentified `eve` is reported ambiguous rather than run. |
| 4 | **On-demand model identity probing** | The brief's first open question is answered — probe on demand, never at install, because the engine's own equivalent *"SPENDS a short model round trip against each of those subscriptions"*. The on-demand probe itself belongs with whoever starts a run. |
| 5 | **`VercelKeyChecking` has no real implementation** | `DOS-keys-budgets` owns provider keys and is running concurrently. This feature declares the protocol and ships `NoVercelKey`, which is the mock's own first-run state. |
| 6 | **The picker is not yet on a screen** | "New research" belongs to `DOS-run-lifecycle` per `SectionCatalog.ownedBy`. The picker is a component for it to compose, and its accent budget of zero assumes that host spends the viewport's one red on `Start research`. |
| 7 | **Nothing spawns a `RunnerInvocation`** | By design — §3. `DOS-run-lifecycle` executes; this feature decides what would be executed and refuses before spend. |

### One finding outside this branch

`packages/dossier-kit` has no `package.json`, so turbo cannot see it and
`pnpm gate` does not run it; there is no `kit:gate` script either. The Swift
tests `DOS-pairing` shipped there therefore run in **no gate**. Flagged rather
than fixed — CP §5 diff-scope discipline, and the package belongs to another
branch's work.
