# plan-DOS-env-completeness

**Spec:** `docs/specs/spec-DOS-env-completeness.md`
**Size tier:** Small — one script, one test, one `.env.example` edit. No UI, no
migration, no API change.
**Branch:** `feature/DOS-env-completeness`, from `ai/monorepo-and-design-contract`.

## Shape

Mirror the sibling exactly (`scripts/env-example-lint.mjs` +
`apps/web/lib/env-example.test.ts`): one implementation at the root exporting
pure functions, a CLI guarded by an `invokedDirectly` check so importing it does
not run the sweep, and a test that imports those functions and runs them over the
whole repo. Two files that look like one pair, not two conventions.

The skip list is the one thing genuinely shared. Export `SKIP_DIRS` from
`env-example-lint.mjs` and import it, rather than copying ten strings that will
drift — the `.claude` / `.worktrees` entries are the ones that must never
diverge, and a copy is how they would.

## Slices — each committed as it goes green

**S1 — share the skip list.** Export `SKIP_DIRS` from `env-example-lint.mjs`
(additive; no behaviour change). Green when the existing
`apps/web/lib/env-example.test.ts` still passes untouched.

**S2 — the reader.** `scripts/env-completeness-lint.mjs`:
`findEnvReads(root)` walking JS/TS sources, matching `process.env.KEY` and
`process.env['KEY']`, returning `{ key, file, line, classification, default }`.
Classification per spec §4.2: `??`/`||` on the read line, or an
undefined/falsy/`== null` guard on the assigned binding within the next 6 lines.
Excludes per spec §4.4, each excluded read retained with a reason so the counts
can be printed. Unit tests over fixture strings — no repo dependency.

**S3 — ownership and reconciliation.** `declaredKeys(root)` mapping each
`.env.example` dir to its declared keys (reusing the sibling's `^KEY=` rule, so a
commented key is documentation and an `=` inside a value is not a declaration).
`ownerFor(file)` = nearest ancestor dir with an `.env.example`.
`lintEnvCompleteness(root)` → findings. Unit tests over a temp fixture tree
proving: declared-in-owner passes; declared-only-in-a-sibling-app fails;
no-owner fails as unowned.

**S4 — the CLI.** Report findings grouped by owning file, print the excluded
counts, exit 1 on any finding, exit 0 with a one-line summary otherwise. Proved
by running it over a fixture tree and asserting both exit codes.

**S5 — document the seven.** Add the §5 keys to `apps/api/.env.example` with
their defaults and what setting each changes. No code touched. Green when the
live-repo sweep in the test passes — it cannot while any of the seven is
undeclared, which makes S5 and S3 verify each other.

**S6 — gate wiring.** The test at `apps/web/lib/env-completeness.test.ts` runs
under `apps/web`'s vitest, which `turbo run test` already covers. Confirm with a
forced run asserting `Cached: 0 cached`.

## Risks, and what each costs

- **The classification heuristic misreads a read.** Bounded by design (spec
  §4.2): the message is wrong, the verdict is not. Covered by fixtures for each
  form.
- **The exclusion list hides a real deploy var.** The counts are printed for
  exactly this reason, and the current 13 exclusions are enumerated in the spec
  so a reviewer can check each one rather than trust the total.
- **`apps/api/dist/` exists in the tree.** It is a stale build artifact
  containing compiled copies of the same reads. `dist` is already in `SKIP_DIRS`;
  a test asserts no finding is ever reported from a `dist` path, because
  double-counting there would be silent and confusing.

## Out of scope

Declared-never-read (spec §8.1), shell/Swift/fastlane env (§8.2), moving
`APNS_HOST` (§8.3), and any change to `packages/mcp` or `LEDGER.md`.
