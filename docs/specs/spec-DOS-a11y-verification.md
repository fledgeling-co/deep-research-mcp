# spec-DOS-a11y-verification — the checks a machine could not make

**Status:** Triaged
**Brief:** `docs/features-to-triage/DOS-a11y-verification.md`
**Surface:** web · admin · macos · design/mocks
**Plan:** `docs/plans/plan-DOS-a11y-verification.md`
**Branch:** `feature/DOS-a11y-verification`

---

## 1. What this is, in one paragraph

Every other item in this fleet built something. This one measures what was
built, on the axes an automated design review explicitly declined to assert, and
fixes what the measurement finds. It is a verification item, so its deliverable
is evidence plus the harness that reproduces it — a claim recorded here without
a command that regenerates it is exactly the kind of assertion this item exists
to replace.

## 2. What is already closed, and must not be re-derived

The brief was written on 8 August against a review of the mocks. Four waves have
merged since, and half the brief is already answered. Re-doing any of it would
spend the run on work that is done.

| Brief bullet | State at `5f3fb8b` | Evidence |
|---|---|---|
| "The dark scheme has never been rendered" | **Closed 2026-08-08.** Rendered, found broken at 141 real failures, fixed in DESIGN.md and all six mocks. | ORCHESTRATOR.md fleet log; DESIGN.md §2 |
| Reduce Motion policy on macOS | **Built and unit-tested.** `MotionPolicy.resolve(reduceMotion:)` → `.staticFilled`, `Theme.motion` carries it, `Primitives.swift:54` and `MenuBarIcon.swift:44` both gate on it. | `ShellPolicyTests`, `ThemeTests.testReduceMotionReachesTheThemeSoTheDotCanStopBreathing` |
| Increase Contrast / Reduce Transparency → flat | **Built and unit-tested.** `VibrancyPolicy.resolve` returns `.flat`/`.strong` under either switch alone; the promotion lives on `Theme.rule` so no call site can forget it. | `ShellPolicyTests.testEitherAccessibilitySwitchAloneDropsVibrancy`, `ThemeTests` |
| Programmatic labels, macOS | **Present.** Every `TextField("")`, `Toggle("")`, `Picker("")` and `SecureField("")` in `apps/macos` carries an explicit `.accessibilityLabel`. | grep of `apps/macos/Sources` |
| Programmatic labels, `apps/web` | **Present.** `htmlFor`, wrapping `<label>`, or `aria-label` on every control. | `login-client`, `budgets-client`, `devices-client`, `pricing-client` |

What is left is therefore narrower and more specific than the brief reads, and
it is stated in §3.

## 3. What this item actually owns

**W1 — the two dark-scheme defects `INDEX.md` deferred to this item by name.**
`design/mocks/html/INDEX.md` lines 140–163 record two findings from 9 August,
measured but deliberately not fixed because a P2 branch should not change the
brand accent and a live sibling branch held the file:

1. The wordmark's proof-red trailing full stop measures 3.96 / 3.66 against dark
   paper and dark shade, below the 4.5 floor **for text**.
2. `.btn-text` renders the light `--ink-secondary` on dark paper in the macOS
   mock, at **1.95** across ten controls and **1.80** on the error wash.

**W2 — the surfaces built after the last sweep, which no probe has ever seen.**
The 8 August review covered four mocks. Since then: the web mock gained Spend
and Credits, the macOS mock gained the whole Cloud sync section, and `apps/web`
gained `/runs`, `/budgets`, `/devices`, `/claim`, `/login`, `/pricing` and the
public `/r/<slug>` as real code. None of it has been rendered and probed.

**W3 — a labelling guard, so the next control cannot ship without a name.**
Both surfaces are labelled today and neither is defended. The acceptance sketch
asks for "asserted by a test" precisely because the present state is an accident
of four careful runners rather than a property of the codebase.

**W4 — the touch-target judgement, made deliberately rather than blindly.**
Two findings sit inside WCAG 2.2 SC 2.5.8's inline exception on the review's
own reading. The exception is narrower than that reading assumes, and the two
cases fall on opposite sides of it. Decided in D2.

**W5 — Reduce Motion verified by rendering, not by reading the stylesheet.**
DESIGN.md §5 records that a wildcard `*{transition:none}` looks like it covers
the surface and does not, because an `animation` runs straight through it. That
defect is invisible to a grep and obvious to `getAnimations()`.

**W6 — screen-reader output recorded as output.** The brief asks for "what was
heard, not just that it was run". Honesty about what this can and cannot produce
is in D3.

**W7 — the budget screen's cognitive load**, the one item on the list that is a
judgement with no gate behind it.

## 4. The decisions

### D1 — The wordmark's full stop keeps its colour. The exemption is real.

WCAG 2.2 SC 1.4.3 exempts "text that is part of a logo or brand name" from any
contrast requirement. `dossier.` **is** the wordmark — DESIGN.md §6 specifies it
as the logotype, trailing full stop included, and the stop is the part carrying
the accent. It is not incidental red text that happens to sit in a nav.

The alternative was lightening dark `--proof` until white-on-it and it-on-paper
both clear 4.5. That trade was already made once in the other direction on 8
August (`oklch(62%…)` → `oklch(58%…)`) to get white-on-proof from 3.95 to 4.65,
and moving it back up would re-break that. **A brand accent cannot simultaneously
clear 4.5 as text on dark paper and give white text 4.5 on top of it** at this
chroma; one of the two has to take the exemption, and the logotype is the one
the standard names.

Recorded, not filtered. This repo has already paid for a probe that excluded a
pair by name — the sweep continues to report it, and the report continues to say
why it is accepted.

### D2 — Inline citations keep the exception. The web nav does not.

SC 2.5.8's inline exception applies where "the target is in a sentence or its
size is otherwise constrained by the line-height of non-target text".

- **Inline citation links `[4]`, `[11]` at ~17×13** are literally in a sentence
  and sized by its line-height. Exempt, and enlarging them would push the
  reading column's lines apart, which damages the register DESIGN.md §3 exists
  to protect. **No change.**
- **Web nav links at ~20px high** are not in a sentence. They are a row of
  discrete targets, and the only thing constraining them is that nobody gave
  them vertical padding. The review's "both sit inside the inline exception" is
  wrong on this one. **Fixed** — padded to clear 24×24 without moving the
  nav's visual rhythm, since padding grows the hit area and not the type.

The distinction matters beyond these two: "it is small" is not the test, "a
sentence made it small" is.

### D3 — What "a VoiceOver pass" can honestly mean here, and what it cannot.

A screen reader announces the accessibility tree. For `apps/web` that tree is
computable and this run captures it verbatim per surface — role, accessible
name, level, state — which is the announcement text itself rather than a claim
about it. That is recorded as **what was heard**.

For macOS and iOS it is not. Driving VoiceOver requires a GUI session and system
Accessibility permissions, neither of which a headless runner has. Claiming a
VoiceOver pass on those surfaces from a unit test would be the same species of
lie as `swift test`'s green `0 tests`. The macOS AX names are asserted where they
are computable — `MenuBarIcon.image(for:).accessibilityDescription` already is —
and the residue is recorded as an open human check with the exact script to run,
in §7.

### D4 — Fixes go where the defect is, never at the call site.

Inherited from the 8 August review, which found three of its findings were
defects in DESIGN.md. `.btn-text`'s missing dark override is a stylesheet-level
omission and is fixed in the mock's own dark block; the nav padding is a
component-level fix in `devices.module.css`, which every app surface shares.

## 5. Acceptance criteria

- **A1** Every one of the six mocks passes the contrast sweep in **both**
  schemes, with the negative control CAUGHT in each run and the theme read back
  off the document, and with the accepted logotype exemption named rather than
  filtered.
- **A2** Every built `apps/web` surface is rendered and swept in both schemes,
  with its denominator recorded.
- **A3** Every interactive control on every built web surface has a non-empty
  accessible name, computed in the browser, and a test fails if one loses it.
- **A4** Every `SwiftUI` control constructed with an empty label literal carries
  an `.accessibilityLabel`, asserted by a test that fails when a new one does
  not.
- **A5** Under emulated `prefers-reduced-motion: reduce`, no surface has a
  running animation — asserted by `getAnimations()` on the live document, not by
  reading the stylesheet — and a negative control proves the probe can fail.
- **A6** The menu bar mark does not breathe under Reduce Motion, asserted at the
  icon rather than only at the policy.
- **A7** Touch targets measured on the rendered implementation; every target
  either clears 24×24 or is recorded against the specific exception it claims.
- **A8** The accessibility tree of each built web surface recorded verbatim.

## 6. Out of scope

- `packages/mcp`. Off limits to this fleet.
- Building `apps/ios`. `DOS-ios-shell` is untriaged; there is no iOS code to
  probe, and mocking one to probe it would be inventing the surface.
- Changing the brand accent. See D1.
- The icon's material read, the iPad's on-hardware density, and menu-bar
  legibility against a busy wallpaper — three of the review's "needs a human"
  items that remain human items. Recorded in §7.

## 7. What stays open for a human, and the script to run

Stated so it is not mistaken for done.

1. **VoiceOver on macOS.** Cmd-F5, then: open the window, Ctrl-Opt-Right through
   Settings. Expect to hear "Keep running when the window is closed, checkbox",
   "Dossier endpoint, text field", "Appearance, pop up button", and on the sync
   sheet "Sync passphrase, secure text field". Then Ctrl-Opt-M twice to the menu
   bar extra: expect "Dossier, running" / "Dossier, needs attention" / "Dossier".
2. **VoiceOver on iOS.** No iOS code exists yet. Belongs to `DOS-ios-shell`.
3. Whether the corroboration mark reads as corroboration to someone not told.
4. Whether the iPad's three-column density is right at 834pt on hardware.
5. Whether the menu bar template mark is legible on a busy wallpaper.
