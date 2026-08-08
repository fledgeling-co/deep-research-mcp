# plan-DOS-runners — implementation

**Spec:** `docs/specs/spec-DOS-runners.md` · **Branch:** `feature/DOS-runners`
**Tier:** Standard — six slices, each independently green.

Every slice ends with `swift build && swift test` in `apps/macos` and a commit.
`pnpm macos:gate` (which adds xcodegen + xcodebuild) runs at slices 6 and at the
end; `pnpm gate --force` runs at the end because no slice touches the JS
workspace until the last.

---

## Slice 1 — the target and the vocabulary

`apps/macos/Package.swift` gains a `DossierRunners` target and a
`DossierRunnersTests` test target. It depends on `AppCore` for
`RunnerAvailability` and `CostBand` — reusing the shell's design-rule types
rather than declaring a second set that could drift from them.

Files:
- `Sources/DossierRunners/RunnerIdentity.swift` — `RunnerID`, `RunnerKind`
  (`subprocess` / `hostedSDK`), `BillingModel` (`subscription` / `metered` /
  `unconfirmed`), `RunnerDescriptor`.
- `Sources/DossierRunners/RunnerCatalogue.swift` — the six, with the mock's own
  label and model line as the display contract, and each subprocess runner's
  binary name, version args, identity pattern, path hints and auth paths carried
  from the engine's adapter table.

Test: the catalogue's six labels and six model lines equal the mock's strings
exactly. That is the pin that stops the picker drifting from the design contract.

## Slice 2 — detection

- `Sources/DossierRunners/RunnerProbe.swift`
- `Sources/DossierRunners/Environment/ProcessProbing.swift` — two protocols,
  `BinaryLocating` (PATH search) and `VersionProbing` (run `--version`), plus
  `FileExistenceChecking`. Real implementations at the bottom; every test injects
  fakes, so **no test spawns a process or touches the home directory**.

The identification rule, in one function:

1. Not on PATH → `.absent`.
2. On PATH, version probe fails or times out → `.ambiguous`, with the two
   distinct reasons the engine separates (timeout = busy machine; non-zero =
   unconfirmed identity).
3. Version matches the identity pattern **or** the resolved binary's *parent
   directory* contains a path hint → identified. Otherwise `.ambiguous`.
4. Identified, and no auth path exists → `.presentUnauthed`.
5. Identified and an auth path exists → `.ready`.

Auth is inferred from a path's *presence*; nothing opens it.

Tests: `grok 0.2.112 (9bbd559437aa)` is ambiguous without path provenance and
ready with it; `2026.07.17-3e2a980` likewise; a `claude` binary at
`/opt/homebrew/bin/claude` whose version says `1.2.3 (Claude Code)` is identified
by version; a path hint of `/claude/` is **not** satisfied by a binary merely
named `claude` at `/usr/local/bin/claude`.

## Slice 3 — the seam and routing

- `Sources/DossierRunners/RunnerExecution.swift` — `RunnerInvocation`
  (`executableURL`, `arguments`, `environment`), `HostedSDKPlan`,
  `RunnerExecution`. No string-command initialiser exists.
- `Sources/DossierRunners/RunnerEnvironment.swift` — the allowlist, and the
  explicit removal of `ANTHROPIC_API_KEY` on the Claude path.
- `Sources/DossierRunners/RunnerRouter.swift` — capability → billing → cost,
  returning `RunnerChoice { chosen, reason, runnerUp, rejected }`.

Tests: each runner's argv, with the model flag in the position that runner's
parser expects (`codex exec -m …` after the subcommand); a subscription runner
beats a cheaper metered one; an `unconfirmed` billing claim does not count as a
subscription; capability filters before billing is consulted; the Claude
environment has no `ANTHROPIC_API_KEY` even when the ambient environment does.

## Slice 4 — skill install

- `Sources/DossierRunners/SkillInstall.swift` — `SkillSource` (digest over the
  sorted `(relative path, bytes)` set), `SkillTarget` (the three CLIs),
  `SkillInstallState` (`absent` / `current` / `outdated` / `linked` / `foreign`),
  `SkillInstaller`.

Behaviour: `current` and `linked` write nothing; `foreign` refuses without an
explicit overwrite; a write stages into a sibling temp directory in the same
parent and swaps.

Tests run against a real temporary directory (`FileManager.temporaryDirectory`),
never the user's home: a fresh install then a re-install writes nothing the
second time; changing one source byte flips `current` to `outdated`; a symlink
target reports `linked` and is not followed; a directory with files and no
manifest reports `foreign` and refuses.

## Slice 5 — the pre-spend guard

- `Sources/DossierRunners/RunnerGuard.swift` — `decide(chosen:probing:)`
  re-probes at start time. `.refused` carries reason, `charged: false`, and the
  alternatives as rows.

Tests: a runner that was `ready` at selection and is `absent` at start is
refused, nothing is charged, and the refusal lists the runners that could still
take the job.

## Slice 6 — the two UI surfaces

- `Sources/DossierUI/Runners/RunnerPicker.swift` — the mock's hairline rows:
  label in chrome, model line in mono, availability chip right, disabled rows at
  reduced opacity and never removed. Declares an `AccentBudget` of **zero** filled
  reds, because the host screen spends the one on "Start research".
- `Sources/DossierUI/Runners/SkillInstallRow.swift` — the Settings row, with the
  three per-CLI chips.
- `Sources/DossierUI/Settings/SettingsView.swift` — replace the placeholder line
  the shell left (*"Cloud sync and skill install land here with DOS-cloud-sync and
  DOS-runners"*) with the real row, leaving the cloud-sync half of the sentence
  intact for `DOS-cloud-sync`.

`DossierUI` gains a dependency on `DossierRunners` in `Package.swift`.

Tests in `DossierUITests`: the picker's accent budget is zero and within budget;
every availability state maps to a chip tone; no state maps to "hidden".

## Rebase and conflict expectations

`DOS-keys-budgets` is running concurrently. The one file both branches plausibly
touch is `apps/macos/Package.swift` (each adding a target). That is a small,
additive conflict; resolve by keeping both targets. Nothing here touches
`packages/mcp`, `packages/contract`, `design/DESIGN.md`, the mocks, or
`pnpm-lock.yaml`.
