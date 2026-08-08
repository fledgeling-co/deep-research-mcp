# DOS-a11y-verification — the checks a machine could not make

**Surface:** macos | ios | web | admin
**Pipeline:** web-pipeline + native
**Priority:** P1
**Source:** "Needs verification" section, design/mocks/html/DESIGN-REVIEW-2026-08-08.md

## What

Close the accessibility work the automated review explicitly could not assert,
and the two defects it found that belong in implementation rather than in a mock.

- **The dark scheme has never been rendered.** Every token in the dark block of
  DESIGN.md is inherited from source and has not been seen on any surface. Render
  all five mocks dark and re-run the contrast gate.
- **Screen-reader flow and output**, on every surface. Nothing has been driven
  with VoiceOver.
- **Programmatic labels on form controls.** The mocks show visible `.lab` text
  above inputs with no association; the implementation must carry real `<label
  for>` / `accessibilityLabel`.
- **Touch targets** for inline citation links (~17×13) and the web nav (~20px
  high). Both sit inside the WCAG 2.2 inline exception, so this is a judgement to
  make deliberately rather than a defect to fix blindly.
- **Cognitive load of the budget screen**, which carries more simultaneous
  numbers than any other surface.

## Why

The automated pass cleared 153 contrast failures to 0 across 968 text nodes, but
a clean gate says no *known computable* defect is present — it is not a verdict
on the design. Dark mode in particular is a whole scheme that has never been
looked at, which is the largest unexamined surface in the product.

## Acceptance sketch

- Dark renders captured for all five mocks; contrast gate run against them with
  the denominator recorded.
- Every form control has a programmatic label, asserted by a test.
- A VoiceOver pass is recorded per surface with what was heard, not just that it
  was run.
- Reduce Motion verified to stop the pulse and the menu bar breathe.
- Increase Contrast / Reduce Transparency verified to drop vibrancy to flat.

## Open questions

- Whether the accessory-widget families, which render in vibrant monochrome with
  no colour available, can distinguish a breached budget from a running job by
  shape alone.
