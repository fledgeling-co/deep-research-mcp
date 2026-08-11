# DOS-icon-proof-value — the icon generator's red is not the brand's red

**Surface:** design · **Priority: P2** · Found by `DOS-brand-assets`, left alone
because `DOS-icon-fidelity` owned the mark; recorded in `ORCHESTRATOR.md` and
never fixed.

## The ask

`design/icon/build-icons.py:30`:

```python
PROOF        = "#C43A2B"   # oklch(52% 0.19 27)
```

The comment and the value disagree. `oklch(52% 0.19 27)` is in gamut and resolves
to **`#BE2323`** — which is what `DESIGN.md` §2 states, what the README badges
use, and what gives the **5.87:1** on paper that §2 quotes. `#C43A2B` measures
**5.08**.

Small, and it is the design contract being wrong inside a generator, which is the
worst place for it: every icon this script emits carries the drift, and the
comment beside it asserts the correct value so a reader confirms rather than
checks.

## What "done" looks like

- `PROOF` is `#BE2323`, the comment still names the oklch it came from, and the
  icons are regenerated so the committed PNGs and SVGs match the source.
- The audit sheet is re-rendered with the corrected master — a stale `audit.html`
  showing the old red is the same class of defect one level up.
- The contrast figure is **measured** and stated, not carried over from
  `DESIGN.md`. If the corrected value does not measure 5.87 on paper, that is a
  finding about §2 rather than a reason to leave the generator wrong.
- The menu-bar template image is unaffected — it is alpha-only and carries no
  colour. Confirm rather than assume.
- `design/icon/audit.html` and `build-icons.py` also still carry the **retired**
  `#6E7278` / `#6E7175` greys (`spec-DOS-a11y-verification.md` §9.3). Same file,
  same pass.

## Read first

`design/icon/build-icons.py` · `design/DESIGN.md` §2 for the accent and its stated
ratio · `ORCHESTRATOR.md`, the `DOS-icon-fidelity` ledger row, which records the
finding · `spec-DOS-a11y-verification.md` §9.3 for the stale greys.
