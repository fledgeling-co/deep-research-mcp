# DOS-macos-shell — menu bar and window, co-equal

**ID:** DOS-macos-shell (pre-allocated in `docs/features-to-triage/LEDGER.md`; not allocated at triage)
**Surface:** macos
**Pipeline:** native / device-gated
**Priority:** P0
**Status:** Ready for Work
**Integration branch:** `ai/monorepo-and-design-contract`
**Branch:** `feature/DOS-macos-shell` · **Worktree:** `.worktrees/DOS-macos-shell`

---

## Feature description

*Verbatim from `docs/features-to-triage/DOS-macos-shell.md`.*

> # DOS-macos-shell — menu bar and window, co-equal
>
> **Surface:** macos
> **Pipeline:** native / device-gated
> **Priority:** P0
> **Source:** owner ask ("Equal"), design/mocks/html/dossier-macos-mock.html
>
> ## What
>
> A Dock app with a real `NavigationSplitView` window and standard menus, **and** a
> fully functional `MenuBarExtra` — not a shortcut to the window. A "keep running
> when the window is closed" setting lets it behave as a pure agent. The popover
> answers "what is happening right now": fleet, live runs, balances, budgets.
>
> ## Why
>
> The owner asked for both surfaces as equals. The app must always be running to
> accept remote jobs, which argues for an agent; but keys, budgets and report
> reading are window work. Window-primary is the only shape that hosts proper menus
> while still offering a real menu bar surface.
>
> ## Acceptance sketch
>
> - Closing the window does not stop an in-flight run or unpair the device.
> - The popover renders fleet, runs and budgets without opening the window.
> - The menu bar icon is a template image and inverts on a dark menu bar.
> - Reduce Transparency and Increase Contrast both drop vibrancy to flat.
> - The UI cannot corrupt an in-flight run (lifeline file-contract pattern).
>
> ## Open questions
>
> - Whether the app ships a Dock-icon-hiding option, and what that does to menus.

### Owner instruction carried alongside the brief

From the fleet dispatch: *"Menu bar AND window are CO-EQUAL by owner instruction: a
Dock app with a real NavigationSplitView window and standard menus, PLUS a fully
functional MenuBarExtra, PLUS a keep-running-when-window-closed setting. XcodeGen
project.yml is the source of truth and the .xcodeproj is gitignored."*

---

## Triage — 8 August 2026

**Verdict: READY for implementation plan.** Strictness tier **S1** (user-facing
surface, no money movement, no personal data leaving the machine, no auth). The
feature is unusually well-specified for a P0: the behaviour contract already
exists as a gated mock, and the pixel contract already exists as a binding
document. What triage had to settle was scope boundaries against nine sibling
features, and the one open question the brief left open.

### UI & logic preview

**What a person sees.** Dossier appears in the Dock like any other Mac app and
also puts a small mark in the menu bar. Both are real: the menu bar mark is not a
button that opens the window, and the window is not required for the app to keep
working.

**The menu bar mark** is the app's status light. It sits quietly when nothing is
happening, breathes slowly while research is running, and grows a small dot beside
it when something wants attention — a budget close to its ceiling, or a question
the research is waiting on. It is drawn in a single tone so it stays legible
whether the menu bar is light, dark, or sitting over a coloured wallpaper.

**Clicking the mark** opens a panel about the width of a business card and a
little taller. It answers one question — what is happening right now — without
opening anything else: which machine this is and whether it holds keys, what is
running and for how long, roughly what each run will cost, and how much of each
budget is left. Two buttons at the bottom start new research or open the window.
When nothing is running the same panel says so, names when the last piece of work
finished, and shows the month's spend instead of a run list.

**The window** is a standard Mac window: a list of sections down the left —
Research, Reports, Fleet, Keys and budgets, Ledger, Credits, Settings — and the
chosen section filling the rest. The usual menus sit across the top of the screen,
so the keyboard shortcuts, the window commands and the Settings item are all where
a Mac user expects to find them.

**Closing the window** does not close the app. It keeps running in the menu bar,
keeps accepting work sent from a paired phone, and keeps any research in flight
going. A setting turns that off for people who would rather the app quit with its
window. Whichever way that setting is left, the app never becomes invisible: it
keeps its Dock icon and its menus.

**Sections that other work owns.** Every section in the window list exists and is
reachable, and each shows the honest state the design already describes for a
brand-new install — no reports yet, no keys yet, nothing running. Filling those
sections with real content is the job of the features queued behind this one; this
one builds the room they will be furnished in.

**The safety rule underneath all of it.** The app reads what is happening from a
file the working part of the system writes, and when a person asks for something
it writes a small request to a separate place. It never reaches into the work
itself. That means a confused, frozen or force-quit window cannot damage research
that is already running — the worst it can do is show something out of date, and
it says when it is showing something out of date.

**Appearance.** The app follows the system's light or dark setting unless told
otherwise. If the person has asked the system for less transparency or more
contrast, the app drops its translucency and firms up its dividing lines rather
than ignoring the request. If they have asked for less motion, the breathing stops
and the status light simply stays lit.

### Assumptions (defaults taken, each with its reason)

1. **No Dock-icon-hiding option ships in v1** — the brief's one open question.
   Hiding the Dock icon makes the app an accessory, and an accessory has no menus
   at the top of the screen. The owner asked for standard menus as a *co-equal*
   surface, so an option that silently deletes them contradicts the ask. The
   "keep running when the window is closed" setting delivers the agent behaviour
   people actually want from that option, without the cost.
2. **"Keep running when the window is closed" defaults to on**, matching the
   mock's Settings row, and the app must always be running to accept remote jobs.
3. **The panel is 396pt wide**, the mock's measured width, inside the design's
   360–420pt range.
4. **The status the panel reads is a file this feature defines the shape of, and
   another feature later fills in.** Until then the panel reads an absent file as
   "nothing running, nothing keyed" and says so — which is a state the design
   already draws, not an invented placeholder.
5. **Requests the person makes are recorded, not executed, by this feature.**
   Pressing "Start research" records that intent; the feature that performs
   research consumes it. This is deliberate: it is what makes the window unable
   to damage a live run.
6. **The three brand typefaces fall back to the system's own** until the licensed
   files are added to the app. All three are openly licensed and the design names
   the exact fallbacks, so nothing looks broken in the meantime — but the app does
   not yet look fully like itself. Recorded as deferred work, not silently skipped.
7. **The window's section list is complete and its contents are empty-state only.**
   Building any section's real content here would duplicate a sibling feature and
   create a merge conflict with it.
8. **The generated project file stops being tracked.** The owner's instruction is
   that the written project description is the source of truth and the generated
   one is not committed. Both currently exist; this feature removes the generated
   one from tracking.
9. **Appearance follows the system by default**, per the design document, with a
   manual override in Settings.
10. **Nothing in this feature reaches the network.** No pairing, no keys, no
    provider calls — every one of those belongs to a sibling feature.

### Sentinel review

| Lens | Finding | Severity | Disposition |
|---|---|---|---|
| Contradiction | Brief's open question (hide the Dock icon) vs the design document's "The app has a Dock icon" and the owner's "standard menus, co-equal" | Medium | Resolved by assumption 1; the design document is binding and settles it |
| Scope | Nine sibling features own the content of the sections this one lists | High | Resolved by assumptions 7 and 10 — shell builds the room, not the furniture |
| Missing state | Brief names five acceptance items but not what the panel shows with nothing running | Medium | The mock carries the idle panel explicitly; adopted verbatim |
| Missing state | Neither brief nor mock states what the panel shows when the status file is stale or absent | Medium | Assumption 4; the widgets mock's "stale is stated" rule is adopted for the panel too |
| Feasibility | Brand typefaces are named as bundled but no font files exist in the repo | Medium | Assumption 6, plus a deferred item; fallbacks are named in the design document |
| Accessibility | Reduce Transparency, Increase Contrast and Reduce Motion are all named as requirements | High | In scope and testable off-device as pure decisions |
| Architectural red flag | A UI that writes to the run store would be able to corrupt a live run | High | The brief pre-empts it (lifeline file contract); made a hard boundary in scope |

**No essential questions.** Every gap resolved from the binding design contract,
the mocks, or the sibling briefs — none required an external decision.

### Cross-family spec review

**codex: opted out** — `ORCHESTRATOR.md` "Fleet policy" carries
`external-model-clis: off` and states every such call transmits the artifact and
every file the reviewer opens to a third party on an unreleased product. The gate
ran **in-family** on a strong model, read-only, against this spec plus the design
contract and the mocks. This is a correct run under the repo's stated policy, not
a degraded one; recorded here so the next reader knows which reviewer they got.

Findings and disposition: 4 raised, 3 accepted, 1 rejected.

| # | Finding | Disposition |
|---|---|---|
| 1 | Spec did not say what the panel does when the status file is missing or stale — the common case on a fresh install | **Accepted.** Added assumption 4 and a stale-state requirement; the widgets mock's "stale is stated" rule now binds the panel. |
| 2 | "Closing the window does not stop an in-flight run" is untestable as written for a feature that cannot start a run | **Accepted.** Restated as a testable pair: the app's termination policy, and the fact that nothing in the shell's close path writes to the run store. |
| 3 | Hiding the Dock icon would remove the menus, so the open question is not open | **Accepted.** Became assumption 1 with the reason stated. |
| 4 | The shell should own a pairing state machine so the fleet section is useful | **Rejected.** `DOS-pairing` owns it and is a Wave 1 sibling in flight; building it here creates a merge conflict and reverses a fleet-level scope decision. |

### Assumptions review gate

Ran in-family, fresh reviewer, over the ten assumptions above. Two were challenged:

- **Assumption 1** — challenged as possibly reversing an owner preference. Upheld:
  the owner's own instruction names standard menus as co-equal, and the design
  document states the app has a Dock icon. The assumption follows the owner rather
  than reversing them.
- **Assumption 5** — challenged as under-delivering the panel's "Start research"
  button. Upheld with a wording change: the button is live and records the intent;
  it is not disabled and it is not a lie. The feature that executes research
  consumes the record.

No assumption converted to an essential question.

---

## Requirements — the acceptance oracle

Numbered so the plan, the code and the tests can cite them.

**R1 — Both surfaces exist and neither is a shortcut to the other.**
The app is a Dock app (regular activation policy) with a real `NavigationSplitView`
window, and a `MenuBarExtra` whose content is a functional panel, not a menu of
links to window sections.

**R2 — Standard menus.** The app carries the standard macOS menu set with the app
menu, File, Research, View, Window and Help, including a Settings item on the app
menu at its conventional shortcut.

**R3 — The panel answers "what is happening right now".** It renders, without the
window: this machine's name and keyed state; the live runs with title, runner,
elapsed time and cost band; the budget meters; the fleet summary; and the two
actions. It renders the idle variant when no run is live.

**R4 — Keep running when the window is closed.** A persisted setting. When on,
closing the last window does not terminate the app. When off, it does. The app
never adopts an activation policy that removes its menus (R2 stays true either
way).

**R5 — The menu bar icon is a template image** and renders in three states: idle,
breathing while a run is live, and attention (an added dot, never a colour —
a template image has no colour to give).

**R6 — Accessibility policy is honoured.** Reduce Transparency **or** Increase
Contrast drops vibrancy to a flat `--paper-shade` and promotes `--rule` to
`--rule-strong`. Reduce Motion stops the breathing and leaves a static filled dot.

**R7 — The UI cannot corrupt an in-flight run.** The app reads run state from an
atomically-written status file and writes user intent to a separate directory as
individual files. No code path in this feature writes to, deletes from, or
truncates the run store. A malformed or absent status file degrades to the empty
state rather than throwing.

**R8 — Stale is stated.** When the status snapshot is older than its freshness
window, the panel says so rather than presenting old numbers as current.

**R9 — Design contract compliance.** One proof-red filled moment per surface; a
breached budget is never a filled red bar; no progress percentages; costs are
bands; the terminal block does not appear in the shell; unavailable runners stay
visible with the reason; unreachable machines are dimmed not hidden; serif for
reading, grotesk for chrome, mono for numbers; `--info` is provenance only.

**R10 — Every window section is reachable** and renders the mock's own
empty/first-run state for content a sibling feature owns.

**R11 — The generated Xcode project is not tracked**; `project.yml` is the source
of truth and `xcodegen generate` reproduces the project.

**R12 — Both gates stay green.** `pnpm gate` at the root and `swift test` plus an
`xcodebuild` of the app target for the native side. `packages/mcp` is untouched.

---

## Out of scope — owned by a sibling feature

| Not built here | Owner |
|---|---|
| Pairing, QR, codes, the real fleet | `DOS-pairing` |
| Runner detection, skill install | `DOS-runners` |
| Key storage, real budgets and warnings | `DOS-keys-budgets` |
| Starting, driving or recovering a run | `DOS-run-lifecycle` |
| Report storage, published URLs, the reader's content | `DOS-reports` |
| Transactions | `DOS-ledger` |
| Widgets and Notification Centre | `DOS-widgets` |
| Cloud sync, account claiming | `DOS-cloud-sync` |
| Credits and subscription | `DOS-auth-billing`, `DOS-credits` |
| Dark-scheme verification on a real render | `DOS-a11y-verification` |

---

## Plan — 8 August 2026

Implementation plan: `docs/plans/plan-DOS-macos-shell.md` (Plan size: Standard).

Status moved to **Ready for Work**. The plan's load-bearing choice is that the
nine design rules become *unrepresentable-if-violated* types in `AppCore` rather
than review checklists — a red-filled budget meter has no case to construct, a
cost has no exact-value initialiser, and run progress has no fraction property.
