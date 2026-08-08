# plan-DOS-a11y-verification

**Spec:** `docs/specs/spec-DOS-a11y-verification.md`
**Branch:** `feature/DOS-a11y-verification`
**Tier:** Standard — one new script, two new test files, three small fixes, one
evidence section.

---

## Shape

The item is measurement-first. Every slice therefore produces a **command and
its output** before it produces a fix, because a fix landed against an unmeasured
claim is how this repo got a stale `--ink-faint` into the token package.

`scripts/contrast-sweep.mjs` already exists and is good: it rasterises through a
canvas so `oklch()` resolves, asserts the theme in the same evaluation that
reports, and runs a negative control. It is reused unchanged for contrast. What
it deliberately cannot do is verify Reduce Motion — it injects
`animation:none!important` globally before measuring, which is correct for
colour and fatal for motion. That is why S2 is a separate probe rather than a
flag on this one.

## Slices

### S1 — Sweep every mock, both schemes. Confirm or refute the two deferred defects.

Six mocks × two schemes through the existing sweep, served over HTTP (the fonts
and the demo rail need an origin). Record examined counts and failures verbatim.
Expect the two `INDEX.md` findings to reproduce; if they do not, that is a
finding about the measurement and is reported as one.

Fix `.btn-text`'s missing dark override in `dossier-macos-mock.html`. Re-sweep.

### S2 — `scripts/a11y-probe.mjs`: names, targets, motion, and the AX tree.

One new script, four probes, each with its own negative control, because a probe
that has never been seen to fail is not a check:

| Probe | Asserts | Negative control |
|---|---|---|
| `names` | every interactive element has a non-empty accessible name | an injected unlabelled `<input>` |
| `targets` | every target ≥24×24, or claims a named exception | an injected 10×10 button |
| `motion` | `getAnimations()` empty under emulated reduce | an injected infinite keyframe animation |
| `ax` | dumps role + name + level per node | n/a — it is a recording, not a gate |

Accessible name is computed the way the browser computes it (`aria-label`,
`aria-labelledby`, `<label>` association, then content), not inferred from
markup shape.

The motion probe runs `reducedMotion: 'reduce'` and injects **no** style
override, which is the whole point.

### S3 — Render and probe the built surfaces that no probe has seen.

`apps/web` `/runs`, `/budgets`, `/devices`, `/claim`, `/login`, `/pricing`,
`/r/<slug>`, and `apps/admin` `/login`. Contrast in both schemes, plus all four
S2 probes. `/runs` needs the API for its populated state; its unauthenticated
empty state renders without one and is the state a stranger sees, so both are
captured where reachable and the reachability is stated.

The macOS Cloud sync disclosure sheet is SwiftUI and cannot be rendered
headlessly. Its design-contract surface — the sheet, the off state, the failure
state, the turn-off confirmation — is `#cloudsync` in the macOS mock, which S1
covers; the implementation's labels are covered by S4. Both facts are stated
rather than the gap being papered over.

### S4 — The guards.

- `apps/web/e2e/a11y.spec.ts` — runs the S2 probes as Playwright assertions
  across the app's own routes, in the project's own harness.
- `apps/macos/Tests/DossierUITests/AccessibilityLabelTests.swift` — scans
  `Sources` for controls constructed with an empty label literal and fails any
  whose modifier chain lacks `.accessibilityLabel`. Source-scanning is the
  honest tool here: SwiftUI's view tree is not inspectable without a third-party
  dependency, and the defect being guarded against is a *source* pattern.
- A `MenuBarIcon` test asserting the mark does not breathe under Reduce Motion —
  the policy is tested, the icon's use of it is not.

### S5 — The fixes S1–S3 find.

Known before starting: `.btn-text` dark override (S1), nav touch targets (D2),
`apps/admin/app/login/page.tsx`'s two unlabelled inputs. Anything else the
probes turn up is fixed here or recorded with a reason.

### S6 — Evidence into the spec, and INDEX.md reconciled.

`INDEX.md` currently contradicts itself on the wordmark — line 136 accepts the
logotype exemption, line 150 reports it as a failure. D1 settles it; the file
says one thing afterwards.

## Risks

- **The dev server may need Mongo and Redis.** Surfaces that cannot be reached
  are reported as not reached, with the reason. A probe that silently skips a
  route and reports clean is the failure mode this whole item exists to name.
- **A computed style read straight after a theme flip returns the interpolated
  colour.** Already handled in the contrast sweep; the new probe must not
  reintroduce it, so it settles before measuring.
- **`git status --porcelain` without `-uall` collapses an untracked directory to
  one line.** Any liveness check in this run uses `-uall`.

## Gates

`pnpm gate --force` (JS), `pnpm swift:gate` grepping `Executed [0-9]+ tests`.
`pnpm mcp:gate` is not run and `packages/mcp` is not touched; the diff is
checked to prove it.
