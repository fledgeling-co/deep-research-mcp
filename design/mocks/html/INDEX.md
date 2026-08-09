# Mock inventory — Dossier apps

The design contract. Built before any app code, per the owner's instruction.
`design/DESIGN.md` is authoritative on pixels; these mocks are authoritative on
**behaviour and interaction** — which surfaces exist, what state each can be in,
and what happens on each control.

Every mock is a single self-contained HTML file with a **demo rail** down the
side that walks every surface and every state, following the precedent set by
`~/Dev/margin/design/mocks/html/margin-ui-mock.html`.

| File | Surface | Status |
|---|---|---|
| `dossier-macos-mock.html` | macOS menu bar popover + main window | built |
| `dossier-ios-mock.html` | iPhone | built |
| `dossier-ipados-mock.html` | iPad, landscape three-column + portrait | built |
| `dossier-web-mock.html` | Web app + published report page | built |
| `dossier-widgets-mock.html` | Live Activities, Dynamic Island, iPhone + Mac widgets, StandBy, Control Centre | built |
| `dossier-pairing-mock.html` | Pairing and fleet states, in depth | built (fleet salvage) |

Rendered captures live in `.playwright-cli/design-md/dossier-local/mock-*.png`.
Serve the directory (`python3 -m http.server 3222`) rather than opening with
`file://` — the fonts and the demo rail need an origin.

**Gated by `design-review` on 8 August 2026 — pass, after fixes.** Report:
`DESIGN-REVIEW-2026-08-08.md`. Real contrast failures went 153 to 0 across 968
examined text nodes; three of the findings were defects in DESIGN.md itself and
were fixed there rather than at the call sites.

**Widget surfaces are now mocked** in `dossier-widgets-mock.html`: Live Activity
(Lock Screen, plus Dynamic Island compact / minimal / expanded and the terminal
states), Home Screen small / medium / large, Lock Screen accessory circular /
rectangular / inline, StandBy, the Control Centre control, and the Mac's
Notification Centre / Desktop widget plus the menu bar's three states. Gated
clean: 140 text nodes examined, 0 contrast failures, 0 heading skips.

## Screens each mock must carry

Nothing here is optional; a surface with no empty, loading and error state is
not mocked, it is sketched.

### macOS

1. **Menu bar popover** — fleet state, live runs, balances, budget meters, quick
   start. The answer to "what is happening right now" without opening anything.
2. **New research** — question composer, runner picker, cost band before spend.
3. **Clarifying questions** — the `/dossier-report` interview, in-app.
4. **Run in flight** — the dark terminal block, pulsing dot, elapsed, cost band.
5. **Reports list** — AI title + one-line summary per row.
6. **Report reader** — the reading register, sources rail right.
7. **Fleet** — devices, rename in place, reachability, pairing by QR + code.
8. **Keys & budgets** — per-key rows, per-key budget meters, provider signup
   links, the breached-budget state.
9. **Ledger** — transactions labelled by run title and summary. Four row
   states: settled, free-panel at `$0.00`, cancelled keeping its committed
   cost, and a run whose title generation failed and says so.
10. **Credits** — balance, top-up, and the cloud-subscriber gate.
11. **Settings** — cloud sync toggle, skill install into Claude/Codex/Cursor,
    runner defaults, custom cloud URL, keep-running-when-closed.
12. **Cloud sync** — the disclosure sheet that precedes the toggle (what will be
    uploaded, itemised; what will not; the passphrase and its irreversibility;
    the stated conflict rule), plus the row's off state, its stalled state, and
    the turn-off confirmation.
13. **States** — first run (no keys), empty lists, loading, offline, run failed,
    budget blocked, no runner available.

### iOS

Fleet · new research · clarifying question (push) · run in flight (+ Live
Activity) · reports · report reader · budgets · ledger · pairing/QR ·
subscription paywall · the same state matrix.

### iPadOS

Landscape three-column (source list · content · inspector), portrait collapse,
and the inspector's absent state on list surfaces.

### Web

**Landing page (`/`)** · dashboard · OTP sign-in · new research (cloud) · run in flight ·
reports ·
**published report page** (the public URL, with MD/distilled downloads) ·
**published report unavailable** (never published / withdrawn / expired /
temporarily unfetchable, each named rather than collapsed to a generic 404) ·
**spend** (balances, usage and the ledger, plus its empty state) · pricing +
Stripe subscribe · pairing a Mac or phone · account linking for anonymous
reports · **detaching a fleet from an account** · admin is out of scope for
these mocks.

**Detaching** was added to `/claim` on 9 August 2026 by `DOS-fleet-unlink`, in
three frames — attached, detaching, and held by another account.
`DOS-fleet-account-link` made linking a claim, which was right and left the
refusal with nothing behind it: a wrong attach had no route out and the state was
permanent from the user's side. The frames draw the asymmetry that is the whole
security property — **the holder can release; the claimant cannot** — so the
refusal frame names the route (the holder detaches, or support does) rather than
offering a button that would be the takeover the claim was built to stop.

The confirm frame is confirmed against what it **costs**, not against a bare
"are you sure": cloud runs stop, budget email stops, and a subscription bought on
those machines before sign-in goes back to them. That last line is the one a
person cannot guess, so it is stated where the decision is made rather than
discovered afterwards. It also says that re-attaching is a new attachment, which
is `linkedAt`'s semantics rendered instead of documented.

**No red fill anywhere on the viewport.** Detaching is a consequence of having
signed in, not the page's headline, and `Claim all N` on the sibling frame is the
only primary `/claim` spends. The refusal is a `chip-warn` on `--warn` — a
statement about ownership, not a breach.

Measured after the change, served bytes hash-matched to disk: light **0 real
failures** (490 examined, negative and gradient controls both CAUGHT); dark **10**,
which is the same 10 the file carried before it (466 examined) — the `dossier.`
wordmark's trailing full stop in `--proof` at 3.80, recorded below and already
handed to `DOS-a11y-verification`. The 24 elements these frames add contribute
none of them.

The attached frame draws no `linkedAt`. Surfacing it is `DOS-fleet-account-link`'s
own declared deferred child and belongs to whoever takes it, so the frame states
the relation and stops.

**Credits** was added to the Spend screen on 9 August 2026 by `DOS-credits`, in
two frames — entitled and not subscribed. The nav had carried five items on
every frame that drew it, so a sixth would have been inventing navigation the
design contract does not carry; and APPS-00 puts balance, usage and the
transaction list on one surface, which a credit balance belongs to. The gated
frame draws **no balance and no top-up button at all**: showing somebody a
`$0.00` balance they cannot add to is the disabled control the brief forbids
wearing a different hat.

The macOS mock's `≈ 6–24 fast runs` was corrected to `≈ 8–24`. Its max half is
exactly derivable from the stated `~$3–7` band (`⌊24.80/7⌋ = 3`, `⌊24.80/3⌋ = 8`)
and its fast half was not: `~$1–3` gives 8, not 6. The product derives the line
from the bands, so a hand-written figure that cannot be reproduced would be
wrong for every balance but one.

The Spend screen was added on 9 August 2026 by `DOS-ledger`. The nav had
carried a `Spend` item since the first web mock and nothing had ever drawn what
it opened — the kind of gap that survives because every frame around it looks
finished. It carries one row per ledger state, including the in-flight
`Committed` row, which is a hairline chip and deliberately **not** a pulsing
dot: that dot and the dark terminal block depict a run executing, and a list of
money is not that.

The macOS **Cloud sync** section was added on 9 August 2026 by `DOS-cloud-sync`.
Settings had carried the toggle since the first macOS mock, and the sheet that
must precede it — the whole of "states plainly what will be uploaded, before it
uploads" — was drawn nowhere. The upload list is itemised rather than
summarised, because the implementation generates both the list and the upload
from one table and a summary cannot be checked against a payload.

Two **key-storage** frames were added to the web mock on 9 August 2026 by
`DOS-key-vault`, and they are the frames that feature exists for. The web mock
had carried one line about server-side keys — "Keys you supply are stored on our
servers so the sandbox can use them" — since the first draft, and nothing drew
the states that sentence implies or the sheet that must precede them.

The first frame draws four rows and four different facts about where money can
be spent from: held for cloud runs, sealed by sync, on a Mac only, and revoked.
**Every label says who can read the key**, not only where it is. That is the
whole point of the frame: `held-in-cloud` rendered as "in the cloud" until this
item, and a person who had read the sync disclosure — "we store the sealed box
and cannot open it" — would take the two for one thing. They are opposite
postures, and the difference is where the user's money can be spent from.

The revoked row is a state rather than an absence, for the reason
`sync-crypto.ts` returns a reason rather than `null`: "revoked" and "never
deposited" are different facts, and a screen that collapses them tells somebody
who deliberately revoked a key that nothing happened.

The second frame is the disclosure, drawn **above** the field rather than beside
it, because the ordering is the design. It is itemised rather than summarised
for the reason the sync sheet is: the implementation generates the list and the
behaviour from one table, and a summary cannot be checked against a payload.

Neither frame spends a red fill. The budgets board never had one — every control
on it is a hairline or a text button — and a deposit button is not where that
changes. Re-measured after they were added: **342 text nodes examined, 0 real
failures in light**; in dark, six, every one the wordmark's trailing full stop,
which is the count below and which rose from five to six because the first frame
draws one more wordmark. The a11y probe returns 67 named elements, 0 unnamed, 0
undersized targets and 0 animations running under Reduce Motion, with all three
of its controls caught.

The **landing page** was added to the web mock on 9 August 2026 by `DOS-web-landing`,
first in the file because it is first in the visitor's order. It was the last web route
with no frame: `/devices`, `/budgets`, `/runs`, `/claim`, `/pricing`, `/login` and the
public `/r/<slug>` were all drawn, and `/` — the one surface a stranger meets before any
of them — was not. Three frames: signed out, signed in, and narrow.

**The page spends its single proof-red fill on the free path**, in the hero. That is the
one decision the frame exists to record. Pairing to your own Mac is free for ever, and a
landing page whose only red moment sold the subscription would misstate the product to
the reader least equipped to notice. The two-path band consequently carries **no red at
all** — free is the featured card by ink border and ink fill, cloud is a hairline card and
a ghost button — because the accent was already spent on that same path further up.

The dark terminal block appears **once**, depicting a run actually executing, which is the
only thing DESIGN.md §1 licenses it for. It is drawn as the run surface rather than as a
dark band with marketing copy in it, which is the failure §1's own self-critique names.
The red fill in that band is the pulsing dot — the *active state* — so no button competes
with it there, and the elapsed counter carries a cost band and no percentage.

No proof-red text rule was drawn anywhere on the page. Small proof-red text on dark paper
measures 3.80 and DESIGN.md §2 states it cannot be fixed by moving the token, so a step
numeral or an eyebrow in the accent would have been a dark failure the moment it existed.
Those use `.lab`, which is `--ink-faint` and passes in both schemes.

Re-measured after the three frames were added: **451 text nodes examined (up from 342),
0 real failures in light**; in dark, ten — six pre-existing and four new, and every one of
the ten is the wordmark's trailing full stop, the WCAG 2.2 SC 1.4.3 logotype exemption
DESIGN.md §2 documents. The four new ones are the four wordmarks the three frames draw
(landing nav, footer, signed-in nav, narrow nav); no other text node moved. The a11y probe
returns 0 unnamed, 0 undersized targets and 0 animations under Reduce Motion, with all
three controls caught. Footer links carry an explicit 24px floor for the same reason the
nav was corrected to one: a footer link is not "in a sentence", so SC 2.5.8's inline
exception does not reach it.

### A note on the two probes that measure these

`scripts/contrast-sweep.mjs` rasterises through a canvas (so `oklch()` resolves
rather than being excluded), asserts the theme in the same evaluation that
reports the result, and where the ancestor walk meets a `background-image`
before an opaque colour it **samples the ground from a render** — the page is
screenshotted with every glyph made transparent, so the pixel under the text is
the ground behind it.

That third step was added on 9 August 2026 because without it the sweep reported
sixteen failures at 1.18:1 across the widgets mock in light and **zero in dark**.
Both answers came from one bug: `backgroundColor` is the only thing a computed
walk can composite, so an element on a Lock Screen or Home Screen gradient has no
ground anywhere in its chain and the walk sails past it to the page. Dark agreed
with the truth by accident, because the dark page ground happened to be roughly
the colour the gradient already was.

It runs **two controls**, and a clean answer is only believed when both are
caught: an unreadable pair on a plain ground, and an unreadable pair on a
gradient ground — the second exists so the bug above cannot come back quietly.
It also disables transitions before measuring, and that is not tidiness. `.btn`
carries `transition: all .18s`; a `getComputedStyle` taken immediately after the
theme flips returns the **interpolated** colour, which is the light value on its
way to the dark one. That reported ten phantom dark failures on a mock that was
clean, every one on the only elements in the file with a transition.

`scripts/a11y-probe.mjs` is the second, and measures what colour cannot: durable
accessible names, target sizes against WCAG 2.2 SC 2.5.8, live animations under
emulated Reduce Motion, and the aria tree verbatim. Its checks live in
`scripts/a11y-checks.mjs`, shared with `apps/web/e2e/a11y.spec.ts` so the CLI and
the suite cannot drift. It carries a control per gate for the same reason.

**Use it rather than reading the stylesheet for a motion question.** DESIGN.md §5
prescribes auditing Reduce Motion by listing every animated selector and checking
each appears in the reduce block. That audit passed on two mocks where nothing
was disabled: both blocks sat *above* the rules declaring those animations, lost
the cascade at equal specificity, and the shimmer and the menu bar breath kept
running. The selector list was right and the render was wrong.

### The one finding that is real and stays

The `dossier.` wordmark renders its trailing full stop in `--proof`, which
measures **3.80** on dark `--paper` and **3.51** on `--paper-shade`. That is the
brand logotype DESIGN.md §6 specifies, stop included, and WCAG 2.2 SC 1.4.3
exempts text that is part of a logo or brand name.

It is **recorded by every sweep rather than filtered out of one**, because a
filter that removes a pair by name is how a genuine 3.95:1 failure survived two
sweeps in this repo. Nine nodes carry it — one on macOS, six on web, two on
pairing — and that count matches the wordmark's occurrences exactly, which is the
check that it is only ever the logotype. The web count rose from five on 9 August
when `DOS-key-vault` added a frame that draws the nav; the two numbers moving
together is the check doing its job rather than a regression.

Darkening the accent makes this direction worse, and it was darkened deliberately
on 9 August: see DESIGN.md §2 for why one token cannot both carry a near-white
label and stay readable as small text on dark paper.

## The two dark-scheme defects recorded here on 9 August, resolved

Both were handed to `DOS-a11y-verification`. Re-measured at
`ai/monorepo-and-design-contract`:

1. **The wordmark's full stop** — reproduces, and is accepted under the logotype
   exemption above rather than fixed. Settled as spec decision D1.
2. **`.btn-text` at 1.95 on dark paper in the macOS mock** — **does not
   reproduce.** `.btn-text` resolves `color: var(--ink-secondary)`, and that
   token *is* redefined in the mock's dark block, so it takes the dark value.
   A sweep of 432 text nodes in dark returns exactly one failure, the wordmark
   stop. The finding was made by `.probe-contrast.js`, a file that no longer
   exists in the repo and cannot be re-run; the most likely explanation is the
   transition artifact described above, which produces precisely this shape —
   a light value reported against a dark ground, on the elements that carry
   `transition: all .18s`. `.btn` is one of them.

   Nothing was changed for it. Fixing a defect that does not reproduce would
   have meant editing a stylesheet against a number no one can reproduce.

### What did need fixing, found by re-measuring

- `.push .ap` in the iOS mock carried `#6E7278`, the pre-repair `--ink-muted`
  DESIGN.md §2 retired. 4.32 on the notification card, in both schemes.
- A caption set a token's **name** in that token's own colour, putting dark
  `--proof` on dark paper at 3.37 as prose. The name now takes the caption's ink
  with the colour on a swatch beside it.
- Two Reduce Motion blocks that named the right selectors and lost the cascade.
- A pairing-code input named only by its placeholder.
- The web nav's 20px targets, filed under the SC 2.5.8 inline exception by the
  8 August review. Only the citation links belong there — the exception is "in a
  sentence, or sized by the line-height of non-target text", and nothing made the
  nav small except the absence of a height. Now 24px, which is the floor exactly
  and leaves the bar's measured 52px unchanged because the wordmark is already 25.
- The proof button's label, which was `#fff` in five mocks, `--on-proof` on the
  web and `.white` on the Mac. All three now take `--on-proof`. §2 forbids pure
  white, and `--paper` is wrong too: it flips to `#131416` in dark.

## Rules these mocks are checked against

Taken from `design/DESIGN.md`; `design-review` gates on them.

- One proof-red **filled** moment per viewport.
- A breached budget is never a filled red bar.
- No fake progress percentages — pulsing dot and elapsed time only.
- Costs are estimate **bands**, never quotes.
- The dark terminal block appears only where a run is actually executing.
- An unavailable runner stays visible, disabled, with the reason stated.
- An unreachable machine is dimmed, never hidden.
- Reading register is serif; chrome is grotesk; every number is mono.
- `--info` marks provenance only, never run status.
