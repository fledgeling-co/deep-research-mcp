# DESIGN.md — Dossier apps

The design authority for Dossier's four client surfaces: **macOS** (menu bar and
window, co-equal), **iOS**, **iPadOS**, and the **web app**. Binding for all UI.

**This document is derived, not invented.** Its tokens are ported from
`~/Dev/margin/DESIGN.md` and verified against the live Dossier site's own
`globals.css` (`~/Dev/dossier-website/src/app/globals.css`) plus measured
computed styles captured from five pages on 8 August 2026
(`.playwright-cli/design-md/dossier-local/`). Where this file and
`margin/DESIGN.md` disagree, that is a deliberate Dossier delta and says so.
Where they agree, do not re-derive: the whole point is that the engine, the
site, the apps and the docs read as one company.

Two registers, as in the parent: the **chrome** (grotesk + mono, recessive) and
the **reading register** (report prose — serif, generous measure). Chrome stays
quieter than content by design. In an app whose entire output is a 60,000-token
report, that rule does most of the work.

---

## 1. Direction

**Adjectives: precise · paper-born · quietly alive.**

The world is the **proof desk** — galley proofs, the editor's pencil,
proofreader's marks, the red pen. Not the cosy library; the working table where
text gets corrected. Swiss structure (hard grid, hairlines, one disciplined
accent) plus proof-desk artifacts (mono metadata, functional highlighter).

Rejected, and still rejected here: *editorial cream + serif + terracotta* (the
reflex for a research product), and *neo-grotesque dark + electric accent*
(category costume — and the reflex for a developer tool, which is what these
apps will be mistaken for if nobody holds the line).

Dials: **VARIANCE 6 · MOTION 3 · DENSITY 4.**

**Theme:** light-first, paper is the identity; a full ink-inverted dark scheme
ships because these apps sit open for the 4–60 minutes a run takes, often at
night. On macOS and iOS the scheme follows the system by default and is
overridable in settings.

### The one motif Dossier owns and Margin does not

The marketing site's strongest recurring object is the **dark terminal block**:
an ink-dark card, mono text, proof-red and `--ok` green picking out one or two
lines. It is the only dark object on a paper ground, and it earns that because
it depicts a real thing — a CLI actually running.

Dossier's apps inherit it as the **run surface**: live run output, the runner
picker's preview, and the setup wizard render as ink-dark mono cards on paper.
Everything else stays paper. This is the app's counterpart to Margin's Eve dock
(§7 of the parent): *one* dark object, and it is the one that depicts work
happening.

## 2. Color

Strategy: **restrained.** Toned paper and ink carry ≥85% of every screen.
Proof-red is the only chrome accent. Values below are the measured live tokens.

```css
:root {
  /* Paper — cool-toned, never cream */
  --paper:         #FBFBF9;
  --paper-shade:   #F4F4F1;
  --paper-deep:    #ECECE8;

  /* Ink — graphite, not pure black */
  --ink:           #17181A;
  --ink-secondary: #43464B;
  --ink-muted:     #63676D;
  --ink-faint:     #63676D;   /* AA on every ground — see below */

  /* Proof red — THE accent, the editor's pen */
  --proof:         oklch(52% 0.19 27);   /* = #BE2323 */
  --proof-deep:    oklch(44% 0.18 27);
  --proof-wash:    oklch(96% 0.02 27);

  /* Highlighter — annotation only */
  --hilite:        oklch(92% 0.12 95);
  --hilite-edge:   oklch(70% 0.13 85);

  /* Hairlines */
  --rule:          rgba(23, 24, 26, .10);
  --rule-strong:   rgba(23, 24, 26, .22);

  /* Semantic — always paired with icon or label, never colour alone */
  --ok:    #1F7A4D;  --ok-wash:    #E8F3ED;
  --warn:  #9A6A15;  --warn-wash:  #F8F0DD;
  --error: #B3261E;  --error-wash: #F9E9E7;
  --info:  #2B5A9E;  --info-wash:  #E9EFF8;

  /* Text tones for use ON a semantic wash. The base semantic colours are sized
     for borders, dots and icons against paper; as small text on their own wash
     they fall under 4.5:1. Measured: --warn on --warn-wash is 4.16. */
  --warn-ink:  #7C540C;   /* 5.91 on --warn-wash */
  --error-ink: #94180F;   /* on --error-wash */
  --info-ink:  #1F4880;   /* on --info-wash */

  /* The one dim tone that is legible inside the dark terminal block.
     --ink-muted on #17181A measures 3.67 and must not be used there. */
  --term-dim: #8B8F95;    /* 5.47 on the terminal ground */
}
```

### The contrast rule that is easy to get wrong

The inherited `--ink-muted` (`#6E7278`) is AA on **`--paper` only** — measured
4.67. On `--paper-shade` it is 4.39, on `--paper-deep` 4.08, and on every
semantic wash between 4.11 and 4.26. All of those fail, and muted text on a
shaded card is the most natural thing in the world to write.

So the token moved: **`--ink-muted` is now `#63676D`**, which measures 4.80–5.49
across paper, shade, deep and all four washes — the smallest change that passes
everywhere. The first design review found this on all four mocks; it is a
system-level defect, not a mock-level one, and fixing it at the call sites would
have left the next screen to rediscover it.

`--ink-faint` was `#6E7175` — within one percent of `--ink-muted` and visually
indistinguishable from it, a distinction that was not doing any work. Both are
now the same value.

Two grounds still need their own tone, because no single muted works on them:

- Inside the **terminal block**, use `--term-dim`. `--ink-muted` on `#17181A`
  measures 3.67 whatever you do to it from the light end.
- As small text **on a semantic wash**, use the matching `*-ink` token. The base
  semantic colours are sized for borders, dots and icons.

For reference, the accent measures **white on `--proof` = 6.08:1** and `--proof`
on `--paper` = 5.87:1, both comfortably AA. `--proof` resolves to sRGB
`#BE2323`.

**The dark scheme was measured on 8 August 2026 and it was broken.** Until then
every dark value was inherited from source and had never been rendered. Rendering
all six mocks dark found **141 real contrast failures**: `--ink-faint` at
`#7C8085` measured 4.29 on `--paper-shade` and 3.95 on `--paper-deep` (now
`#8A8E94`, 5.17/4.77), and the `*-ink` tokens — added for light mode and never
given dark values — inherited their light values onto dark washes at 1.79–2.32.
Both are fixed above. The lesson generalises: a token block that has never been
rendered is not a design, it is a guess with syntax.

**The dark accent was wrong until 8 August, and the check that should have caught
it was built so it could not.** Dark `--proof` was `oklch(62% 0.17 27)`, which
rasterises to `#D9544B`; white on it measures **3.95:1** and fails AA. It became
`oklch(58% 0.17 27)` (`#CB473F`), where white reaches 4.65.

**That fix was measured against a pair this document forbids.** White is not what
sits on a proof-red fill — the accent budget's own rule two paragraphs below is
"Pure `#FFF` / `#000` never", so the label is `--paper` (`#FBFBF9`). `--paper` on
`#CB473F` measures **4.49**, and misses AA by 0.01. The 4.65 was true and about
nothing the product renders. Measure the pair that is painted, not the pair that
is easy to look up.

Dark `--proof` is therefore **`oklch(57% 0.17 27)`** (`#C8433C`). The window is
narrow and closes from both ends, because one token is doing two jobs:

| dark `--proof` | `--paper` on the fill | fill on `--paper` | on `--paper-shade` | on `--paper-deep` |
|---|---|---|---|---|
| `oklch(58%…)` | 4.49 ✗ | 3.96 | 3.66 | 3.37 |
| **`oklch(57%…)`** | **4.69 ✓** | **3.80** | **3.51** | **3.23** |
| `oklch(56%…)` | 4.90 ✓ | 3.63 | 3.36 | 3.09 |
| `oklch(55%…)` | 5.11 ✓ | 3.48 | 3.22 | 2.97 ✗ |

Carrying a near-white label wants the fill **darker**; staying visible as a fill
on dark paper wants it **lighter**. 57% is where the smaller of the two margins
is largest (0.19 over the 4.5 text floor, 0.23 over the 3:1 non-text floor on
`--paper-deep`). `DOS-auth-billing` measured the same numbers independently and
proposed 56%; that reading checked the fill against `--paper` and `--paper-shade`
only, and on `--paper-deep` 56% leaves 0.09.

**Proof-red as small TEXT on dark paper cannot be fixed by moving this token**,
and darkening it makes that direction worse — 3.96 becomes 3.80. The only
instance is the `dossier.` wordmark's trailing full stop, which WCAG 2.2 SC 1.4.3
exempts as part of a logotype (§6 specifies the stop as part of the mark). It is
reported by every sweep rather than filtered out of one, because a filter that
removes a pair by name is how the 3.95 above survived two passes.

The reason it survived two dark sweeps is worth more than the fix. The sweeps
excluded every white-on-`oklch()` pair as the artifact described below. In light
that exclusion is correct — the real value is 6.08. In dark it silently
discarded a genuine failure, because the filter keyed on *the colour being
unparseable* rather than on *the measured ratio*. A filter that cannot fail on
the pair it is filtering is not a check.

Measure by resolving the element's own painted background and computing the
ratio. Never exclude a pair by name.

**A note for whoever runs the next automated pass:** a contrast probe that
cannot parse `oklch()` reports every red-filled button as **1.04:1** white-on-
paper, because it fails to read the button's own background and walks up to the
page. That number is an artifact. Measure the accent by rasterising the colour
before believing any tool that flags it.

```css
/* Ink-inverted dark. Measured and corrected 8 August 2026 — see above. */

[data-theme="dark"] {
  --paper: #131416; --paper-shade: #1B1C1F; --paper-deep: #222327;
  --ink: #ECEDEE; --ink-secondary: #B9BCC0; --ink-muted: #8B8F95; --ink-faint: #8A8E94;
  --proof: oklch(57% 0.17 27); --proof-wash: oklch(28% 0.05 27);
  --hilite: oklch(38% 0.09 95); --hilite-edge: oklch(60% 0.11 85);
  --rule: rgba(236,237,238,.12); --rule-strong: rgba(236,237,238,.24);
  --ok: #4FB07E;  --ok-wash: #17281F;
  --warn: #C79A45; --warn-wash: #2A2313;
  --error: #D8695F; --error-wash: #2C1614;
  --info: #7CA6DE; --info-wash: #16202E;

  /* In dark the *-ink tokens EQUAL the base semantic tokens. The light-mode
     problem inverts: there the base was too dark-on-its-own-wash only in the
     sense of being too light; here the base already IS the light tone and reads
     correctly on a dark wash. Carrying the light values down measures 2.32
     (warn), 1.95 (error) and 1.79 (info) — all badly failing. */
  --warn-ink:  #C79A45;   /* 6.03 on dark --warn-wash */
  --error-ink: #D8695F;   /* 4.96 on dark --error-wash */
  --info-ink:  #7CA6DE;   /* 6.54 on dark --info-wash */
  --term-dim:  #8B8F95;   /* the terminal block is dark in both schemes */
}
```

**Accent budget, enforceable:**

- One proof-red **filled** moment per viewport — the primary action *or* the
  active state, never both. Red text, rules and washes are exempt from the
  budget; only fills count.
- Proof-red never appears in the reading column of a report.
- Highlighter yellow marks annotated or selected text only. Never a badge,
  never a chart series, never a confidence indicator.
- Pure `#FFF` / `#000` never, in either scheme. The one sanctioned white is a
  form field's fill (§7).

### Dossier's delta: what `--info` means here

In the parent, `--info` is "the deep-research role" — it marks the research
surface because research is a special guest in a writing app.

**In Dossier, everything is research, so that role would mark everything and
therefore nothing.** `--info` is re-scoped to **provenance**: citation
numerals, source-type chips, verified-source state, the independent-domain
count, and the evidence registry. It marks *where a claim came from* and
nothing else. It is never a run status, never a success, never a CTA.

Run status uses ink tones plus the pulsing dot (§5). Resist the pull to make
"running" blue.

## 3. Typography

Three faces, strict roles. **No serif in chrome; no grotesk in the reading
column.** That separation is what keeps the two registers legible as registers.

```css
--sans:    "Bricolage Grotesque", "Albert Sans", ui-sans-serif, system-ui, sans-serif;
--mono:    "Space Mono", ui-monospace, Menlo, monospace;
--reading: "Newsreader", ui-serif, Georgia, serif;
```

Scale (px): `12 · 13.5 · 15 · 17 · 20 · 25 · 32 · 44`. Chrome UI 13.5–15 at
line-height 1.45; reading 17 at 1.6, 68ch measure.

- **Mono is the utility voice** and it does more work here than in the parent,
  because this app is mostly numbers: costs, balances, budgets, token counts,
  durations, run ids, timestamps, model names, citation counts, pairing codes.
  ALL-CAPS mono labels at 11–12px, tracked +0.08em.
- Body prose is never mono and never all-caps.
- Headlines: sans 500–600, tracking −0.015em at 32+, in-product ceiling 44px.
- A **pairing code** is mono, 25–32px, tracked +0.12em, grouped in threes. It
  is read aloud across a room; that is its whole job.

## 4. Spacing, shape, elevation

- **4px base**: 4 · 8 · 12 · 16 · 24 · 32 · 48 · 64 · 96.
- **Radius: soft-rounded** — 8px inputs and small controls, 10px menus, 14px
  cards and popovers, 18–22px floating panels, full pills on action buttons and
  chips. *Note the divergence from the marketing site*, which measured 0px on
  its buttons: the site is a document and can be hard-edged, an app people sit
  in all day reads cold that way. The precision lives in the hairlines and the
  mono, not in sharp corners.
- **Elevation: borders first.** Rest state is a hairline `--rule`. Floating
  surfaces get exactly one shadow token — `0 12px 32px rgba(23,24,26,.14)` —
  plus the hairline. No stacked shadow systems, no glass on content.
- **Rule a line wherever the proof desk would**: between ledger rows, between
  runs, under headers, between sources.
- **Reading layout for reports**: one left axis for eyebrow, title, standfirst
  and prose. The sources rail sits **right**; the left margin is reserved for
  annotation marks.

## 5. Motion

**Quiet, with one spring.** 160–220ms `cubic-bezier(.3,.7,.4,1)`, state changes
only. No entrance choreography, no scroll reveals.

**Progress is a state change, not choreography.** A run in flight is a pulsing
status dot and a mono elapsed counter — not a spinner, not a marching
indeterminate bar, not a progress percentage the system cannot honestly
compute. A 4–60 minute job that fakes a percentage is lying, and the parent's
§12 already names the pulsing dot as the sanctioned pattern.

The playfulness budget is spent in one place: the **menu bar icon**, which
carries the only animation in the product — a slow breathing state while a run
is live. Nothing else moves.

`prefers-reduced-motion` / **Reduce Motion**: all animation off, the pulse
becomes a static filled dot, transitions become 150ms fades.

**"All animation off" means every animated selector needs its own `animation:
none`.** A wildcard `*{transition:none}` looks like it covers the surface and
does not — it disables transitions, and an `animation` keeps running straight
through it. The macOS mock shipped exactly that gap: the loading shimmer
(`.skel`) kept moving under Reduce Motion because the only wildcard in the block
addressed transitions. Audit by listing every selector declaring an `animation`
and checking each appears in the reduce block, rather than trusting a wildcard.

## 6. Signature

**The corroboration mark** — three overlapping planes whose triple intersection,
and only the triple intersection, is proof-red.

It is the argument the engine makes, drawn: a claim is supported where
*independent* sources overlap, and support is counted in independent registrable
domains rather than in how many backends agreed. Two sources overlapping is a
darker ink blend and nothing more; it takes all three to turn red.

Master at `design/icon/icon.svg`, menu-bar template at
`design/icon/icon-template.svg`, raster sets beside them, and the scored
comparison against the two rejected directions at `design/icon/audit.html`
(11/12, no failures on the non-negotiable checks). Regenerate from
`design/icon/build-icons.py` — geometry and material are named constants there,
so a change is a parameter edit, never path surgery. The build script emits the
master itself, not just the three directions, which is what keeps that true.

**The material is authored as four named layers** — `bg` the tile, `mid` the
three planes, `fg` the finding, `highlight` the tile's own light. The plane
material is the value stack, not hue: an upper-edge specular, an inner ramp
deepening downward, the pairwise multiply, and a contact shadow masked out of
the discs' union. Change any of those through the constants; adding a hue is a
palette change and needs this section edited first.

Rules for using it:

- **The pairwise blends are authored, not baked.** Wherever two planes cross the
  ink visibly multiplies. That bleed-through is what survives system tinting and
  what a flattened raster cannot fake.
- **The red core is a shape and stays a shape.** It never becomes a glyph, a
  numeral or a letterform.
- **One accent still means one accent.** The mark contains the product's only
  sanctioned red; a viewport showing the icon at size has spent its red moment.
- Wordmark is `dossier.` — lowercase sans 600, trailing full stop, as the site
  sets it. The mark sits left of it at cap height.

Margin owns the caret `‸` and Dossier never uses one. The previous Dossier mark
— a vermillion wax seal impressed with a slab-serif D on an archival ink ground
— is **retired at the owner's direction** and must not be reintroduced.

Two liabilities, recorded rather than hidden: three overlapping discs sit near
the Venn-diagram and Mastercard/Olympic trefoil families, and the defence is
that the accent is confined to the triple intersection, which no generic trefoil
does. And the accent now reads on **chroma more than on luminance**: the
material pass deepened the overlaps, which moved the regions around the core
from light to dark, so the core measures 1.51:1 against its neighbours at 16px
where it used to measure 2.20:1. It is unmistakable in colour and it is weak in
a grayscale render. That trade was taken deliberately — the mark's own body went
from 1.58:1 to 2.86:1 against the tile and from 16% to 48% of its area clearing
3:1 — and it is not free.

~~And the material read is the weakest part of the master — it was
hand-authored only, with no raster reference scored against it, so a fidelity
pass is the obvious next improvement.~~ **Closed 2026-08-09 by
`DOS-icon-fidelity`.** Engine B (Arrow) and Engine C (three rasters against
same-register `apple-2026` exemplars) were run, the bounded loop scored the
master against the winning raster at five sizes over seven rounds, and five
blind Claude judges preferred the result over the original 5–0 including a
position-flipped control. The 1024 composite moved 0.5502 → 0.6036 and 16px
self-contrast 0.355 → 0.517. Detail, and what is still unmeasured — no human
review, one judge family, no LPIPS — is in `design/icon/audit.html`.

## 7. Components — the app vocabulary

The parent's chrome vocabulary (buttons, popovers, chips, forms, toasts)
applies unchanged. These are the surfaces Dossier adds.

- **Provider key row.** Provider name in sans, key state as a mono chip
  (`SET` / `NOT SET` / `INVALID`), a hairline-ruled row. The key itself is
  never rendered in full — last four characters in mono, the rest as a fixed
  bullet run. A "get a key" tertiary link sits on the row, because a stranger
  with no key is the common case.
- **Budget meter.** Per key, always. A hairline track with an ink fill, a mono
  `$spent / $limit` pair, and the period. **A meter at or over its ceiling is
  never a filled red bar** — `--error` is close enough to `--proof` by family
  to read as a second red moment, so the breach carries its role by icon, label
  and `--error-wash`. This rule is inherited verbatim from the parent §12 and
  is the single easiest thing to get wrong on this screen.
- **Spend ledger row.** The transaction list is legible by contract: each row
  is the run's **AI-generated title** in sans, its **one-line summary** in
  `--ink-muted`, and the amount in mono, right-aligned. A bare amount and a
  timestamp is not an acceptable row.
- **Device / fleet row.** Machine name (renameable in place on macOS), a state
  dot, and mono detail — reachable, keyed, running *n*, or last seen. An
  unreachable machine is dimmed to `--ink-faint`, never hidden: a fleet that
  silently drops a machine is how a user concludes the product is broken.
- **Runner picker.** The engine choice (Claude Opus 5 / Sonnet 5, Codex, Cursor,
  Vercel AI SDK, eve) as a list of hairline rows carrying a mono model id and
  effort. Unavailable runners stay visible and disabled with the reason stated
  in mono — "not installed", "not signed in", "no key" — because the reason is
  the actionable part.
- **Run card.** The dark terminal block of §1. Ink-dark surface, mono output,
  the pulsing dot, elapsed time, and the cost band. Cost is always shown as an
  **estimate band, never a quote** — the engine's own rule, and the UI must not
  quietly harden it into a number.
- **Report card.** Title, one-line summary, backend chips, source count, date.
  Opens the reading register.
- **Pairing.** A QR code on paper with a hairline frame, the mono code beneath
  it (§3), and an explicit expiry counting down in mono.

## 8. Data viz

Ink-first: bars and lines in ink tones, the one emphasised series in
proof-red, grid rules at `--rule`. Never rainbow palettes. Where the accent
budget and the chart collide, **the accent budget wins** and the chart's
emphasis moves to the strongest ink tone.

The measured colour census on the marketing site returned two saturated
colours — `#FF8A75` and `#5EC08C` — that appear in its diagrams. They are
**not** brand tokens and must not be lifted into the apps; the system permits
one accent.

## 9. Voice

Plain, precise, a little dry — an editor, not a mascot. Verbs name outcomes
("Start research", "Stop", "Publish", "Add credits"), never "Submit". Costs,
ETAs and uncertainty are stated plainly and early. Errors say what happened and
what to do, with no apology theatre.

Two rules carried from the engine, because they are the product's honesty:

- **Say whether a constraint was enforced or merely requested.** A date window
  is a real filter on some backends and a sentence in a prompt on others; the
  UI must show which, not flatten them.
- **Agreement is not corroboration.** Where support is shown, it is counted in
  independent domains, never in how many backends agreed.

## 10. Platform translation

The tokens are platform-neutral; these are the bindings.

### Shared rule

**Chrome the OS owns uses the OS's material and font. Content Dossier owns uses
Dossier's.** System menus, sheets, alerts, share sheets, form pickers, toolbars
and system controls take SF Pro and the platform's own materials. Everything
inside our content area — reports, ledgers, meters, run cards — takes
Bricolage / Space Mono / Newsreader on paper and ink. This is the same
discipline as the parent §13's "glass on chrome only; content stays paper", and
it keeps the apps native without diluting the brand.

Bundle Bricolage Grotesque, Space Mono and Newsreader in the app targets; do
not rely on them being installed.

### macOS

- **Both surfaces are first-class.** The app has a Dock icon, a real
  `NavigationSplitView` window with standard menus, *and* a `MenuBarExtra`
  that is fully functional rather than a shortcut to the window. A "keep
  running when the window is closed" setting lets it behave as a pure agent for
  users who want that; the window is not required for a run to proceed.
- **Menu bar popover**: 360–420pt wide, paper ground, hairlines. It shows fleet
  state, live runs, balances and the budget meters — the answer to "what is
  happening right now" without opening anything.
- The menu bar **icon is a template image** and follows the constraints in §6.
- Vibrancy is used on the window's sidebar only. Content is paper, always.
- Respect Increase Contrast and Reduce Transparency: both drop vibrancy to a
  flat `--paper-shade` and promote `--rule` to `--rule-strong`.

### iOS

- Reference frame iPhone 16 Pro, 393×852pt. Dynamic Island present — nothing
  load-bearing in the top 59pt.
- Minimum touch target 44×44pt, which raises the parent's 36px button floor.
- The ledger, budgets and fleet are the three tabs that matter; a run in flight
  is surfaced on every one of them via a persistent slim status row, because a
  user who opened the app during a run wants that first.
- Live Activity for a run in flight, showing elapsed time and state. It carries
  the pulsing dot and no fake percentage.

### iPadOS

Inherits the parent §13 in full: the Mac's **structure** with the phone's
**material** — persistent source list, content pane, trailing inspector.

- **Landscape primary**; in portrait the source list collapses to an overlay
  and the inspector drops, and the content pane keeps its measure.
- Glass on chrome only. Content stays paper.
- The inspector is for surfaces that have something to inspect — a report, a
  run. On list surfaces it goes away rather than showing an empty shell.
- Reference frame iPad Pro 11", 834×1194pt, no Dynamic Island.
- **Not a stretched phone build.** A two-column phone layout blown up to 834pt
  is the failure this section exists to prevent.

### Web

The closest to the marketing site, and the only surface where the site's
squared, hard-edged treatment may appear — in the published report pages, which
are documents. The application chrome uses the soft radii of §4.

## 11. Do / Don't

**Do**: rule hairlines generously · spend red once per view · keep costs and
their uncertainty visible · state why a runner is unavailable · let the
terminal block be the one dark object · keep the reading register serif and
uncluttered.

**Don't**: a second accent · cream backgrounds · serif chrome · gradients ·
shadows on resting elements · dark-glass panels behind reading text · fake
progress percentages · a red filled bar for a breached budget · highlighter
yellow anywhere but on annotated text · a stretched-phone iPad layout ·
lifting the marketing diagrams' coral and green into the product.

<!-- self-critique: Every section is now either measured or inherited; §6 was the
     one hole and is closed, though the mark's material read is its weak point —
     hand-authored only, with no raster reference scored against it, so a
     fidelity pass is the obvious next improvement. Two risks I can name. First,
     §10's "OS chrome vs our content" line is clean in principle and will be
     argued over in practice at the boundary — a SwiftUI List row is arguably
     both; the tiebreak is that anything showing Dossier data takes Dossier's
     type. Second, the dark terminal block (§1) is the most likely thing to
     metastasise: it is attractive, and the moment it is used for anything other
     than depicting a run actually executing, the "one dark object" discipline is
     gone and the apps become the neo-grotesque dark tool the direction
     explicitly rejects. Evidence gaps: the public site dossier.fledgeling.app
     did not resolve on 8 August 2026, so all measurement came from the local dev
     server at localhost:3111; no dark-scheme render was captured, so the dark
     values are inherited from source rather than seen. -->
