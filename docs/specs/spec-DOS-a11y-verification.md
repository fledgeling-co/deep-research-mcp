# spec-DOS-a11y-verification — the checks a machine could not make

**Status:** In review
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
   **This one does not reproduce** — see §8 and the resolution in `INDEX.md`.
   Recorded as claimed here so the two readings sit beside each other.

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

The alternative was lightening dark `--proof` until the stop clears 4.5 as text.
The accent moved in the **opposite** direction during this run, to `oklch(57%…)`,
because the label a red fill carries was measuring 4.49 (§8, DESIGN.md §2). One
token is pulled two ways: readable as small text on dark paper wants it lighter,
carrying a near-white label wants it darker, and **no single value does both** at
this chroma. Something has to take an exemption, and the logotype is the one the
standard names. The stop is now 3.80 on dark paper, worse than when this was
written, and still exempt.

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
defects in DESIGN.md — and applied again here: the dark accent, the label a red
fill carries, and the missing `--on-proof` token were all fixed at the token
rather than at the eleven call sites that render a red button. The nav padding is
a component-level fix in `devices.module.css`, which every app surface shares.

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

---

## 8. What was measured, and what it said

Every figure below is the output of a command in this repo, re-runnable. Serve
the mocks over HTTP (`python3 -m http.server 3242 --directory
design/mocks/html`); the app on `pnpm --filter web dev`.

### 8.1 Contrast — six mocks, both schemes (A1)

`node scripts/contrast-sweep.mjs <url> [light|dark]`

| Mock | examined | grounds sampled | light | dark |
|---|---|---|---|---|
| macos | 432 | 7 | 0 | 1 |
| ios | 292 | 11 | 0 | 0 |
| ipados | 151 | 1 | 0 | 0 |
| web | 281 | 1 | 0 | 5 |
| widgets | 140 | 37 | 0 | 0 |
| pairing | 224 | 1 | 0 | 2 |

Both controls CAUGHT on all twelve runs, and the theme read back off the document
matched the one requested on all twelve. The eight remaining dark nodes are the
`dossier.` logotype's trailing full stop — one on macos, five on web, two on
pairing, which is exactly the wordmark's occurrence count. Accepted under D1.

### 8.2 Contrast — every built web surface, both schemes (A2)

Same command against `localhost:3150`. `/` `/runs` `/budgets` `/devices`
`/login` `/pricing` `/claim`: **0 failures in light, and in dark only the same
logotype stop** (absent from `/pricing`, which draws no nav). Denominators 5–14
because these are the signed-out states — a stranger's view, and the only one
reachable without Mongo and a paired device.

The populated `/budgets` and `/runs`, and the public `/r/<slug>`, were **not**
swept: they need seeded Mongo and Blob. Recorded as not reached rather than
counted as clean.

### 8.3 Names, targets, motion — every surface (A3, A5, A7)

`node scripts/a11y-probe.mjs <url>`; three controls per run, all CAUGHT
everywhere.

| Surface | controls named | unnamed | undersized | inline-exempt | animating under reduce |
|---|---|---|---|---|---|
| macos mock | 89 | 0 | 0 | 4 | 0 |
| ios mock | 62 | 0 | 0 | 3 | 0 |
| ipados mock | 35 | 0 | 0 | 7 | 0 |
| web mock | 55 | 0 | 0 | 4 | 0 |
| widgets mock | 2 | 0 | 0 | 0 | 0 |
| pairing mock | 54 | 0 | 0 | 0 | 0 |
| six web routes | 2–6 each | 0 | 0 | 1 | 0 |

Before the fixes: the macOS mock had **6 animations running under Reduce Motion**
(`sh` on `.skel`) and the widgets mock **2** (`breathe` on the Control Centre tile
and the menu bar mark). The web mock and the pairing mock had **20 and 10**
undersized nav targets. The iOS mock had one control named only by a placeholder.

### 8.4 Reduce Motion, Increase Contrast, Reduce Transparency on macOS (A6)

Policy and wiring were already built and unit-tested; what was missing was a test
that the *mark* consumes the policy. `MenuBarIcon.isBreathing` is now that test.
`pnpm swift:gate`, grepping `Executed [0-9]+ tests`:

```
Executed 246 tests, with 0 failures     # packages/dossier-kit
Executed 387 tests, with 0 failures     # apps/macos
```

Increase Contrast and Reduce Transparency: `VibrancyPolicy.resolve` returns
`.flat`/`.strong` under **either** switch alone, `Theme.rule` carries the
promotion so no call site can forget it, and `RootWindow` swaps
`.regularMaterial` for `theme.paperShade`. Asserted by
`ShellPolicyTests.testEitherAccessibilitySwitchAloneDropsVibrancy` and three
`ThemeTests`. Verified by reading the wiring and running the tests — **not** by
toggling the switches on a Mac and looking, which is in §7.

### 8.5 What a screen reader announces (A8)

The aria tree, captured verbatim before any probe element is injected. Two
findings came out of reading it:

- `/claim` announced `text: "Claim your reports"` and `/pricing` announced
  `paragraph: "Cloud runs"` where every sibling page announces
  `heading [level=1]`. Two pages with **no heading at all** — nothing for a
  screen-reader user to navigate by, on a surface whose siblings all have one.
  Both now announce `heading … [level=1]`, using the `h1 className={styles.label}`
  pattern `/runs`, `/devices` and `/budgets` already use.

What `/login` announces now, as an example of the recorded form:

```
- main:
  - text: dossier.
  - heading "Sign in" [level=1]
  - paragraph: We will email you a six-digit code. There is no password, …
  - text: Email
  - textbox "Email":
    - /placeholder: you@example.com
  - button "Email me a code"
  - paragraph: No password to forget. We never ask for one.
```

The OTP step announces `group "Six-digit sign-in code"` containing six
`textbox "Digit n of 6"`, which is the right shape: six positional boxes are one
question, and announcing them as six unlabelled fields would be the defect.

An empty `alert` node appears at the end of every dev-server capture. It is not
in the DOM — `[role="alert"], [aria-live]` returns nothing — and it is the
Next.js development overlay, absent from a production build.

**This is not a VoiceOver pass on macOS or iOS, and is not recorded as one.**
See D3 and §7.

### 8.6 Cognitive load of the budget screen (W7)

The brief's premise was checked rather than repeated. Counting numeric tokens per
frame:

| Surface | numbers | distinct | grouped rows |
|---|---|---|---|
| web · **Spend** | 55 | 44 | 10 |
| macos · Run in flight | 48 | 31 | 0 |
| web · Dashboard | 34 | 25 | 7 |
| macos · Ledger | 26 | 21 | 4 |
| macos · **Keys & budgets** | 18 | 16 | 4 |

**The premise is true on web and false on macOS.** The web's Spend screen is the
densest surface in the product; the Mac's budget screen is fourth, behind a run
in flight and the ledger. The reason is structural rather than a design slip:
APPS-00 requires balance, usage and the transaction list on one surface, and the
web nav has carried five items on every frame that draws it, so four kinds of
money — balance, ceiling, spend to date, credits — landed on one page. The Mac
splits them across three sections and has no such pressure.

At 44 distinct numbers the question is not the count but whether anything has to
be *held*. The built surface chunks: `h1 "Keys & budgets"`, `h2 "Credits"` and
an `h2` period heading, each with an id. The mock labels those regions with
`div.lab` instead, so **the implementation is ahead of the mock here** — and
promoting them in the mock would break the demo rail's own heading order, which
is how the 8 August review found heading skips.

Residual risk, recorded rather than closed: the four kinds of money are
distinguished only by their row labels, and whether that reads as one surface or
four is a judgement for a person looking at a populated screen. That is the part
the brief correctly said a machine could not make.

## 9. Findings for the orchestrator

1. **The API does not boot on the integration branch.** Two independent Nest DI
   failures, fixed here because nothing e2e could run otherwise:
   `HmacStripeWebhooks` / `JwsAppleWebhooks` registered with `useClass` while
   taking defaulted constructor parameters Nest cannot see, and `CreditsModule`
   never importing the `BillingModule` that binds `ENTITLEMENTS`. **No gate
   covers this class of defect**: `pnpm gate` is lint, typecheck and build, none
   of which instantiate a module, and the unit tests construct these classes
   directly. Every Playwright suite in the repo starts the API from
   `playwright.config.ts`, so the whole e2e harness was down. Worth a
   boot-the-container smoke test in the gate.
2. **The dark accent moved**, `oklch(58%…)` → `oklch(57%…)`, and
   `Palette.swift`'s dark proof was a stale `#E06A5B` at 3.18:1. Both in §8 and
   in DESIGN.md §2. Whoever reviews this should know the brand accent changed.
3. **`design/icon/build-icons.py` and `design/icon/audit.html` still carry the
   retired `#6E7278` and `#6E7175`.** Not touched — `DOS-icon-fidelity` owns the
   icon, and these are an audit harness rather than product surface.
4. **`Palette.swift`'s dark `proofDeep` (`#C4574A`) and `proofWash` (`#3A1D1A`)
   have no counterpart in DESIGN.md's dark block**, which omits `--proof-deep`
   entirely; `tokens.mjs` supplies `oklch(52% 0.16 27)` and the two disagree.
   No measured failure, so not changed.
