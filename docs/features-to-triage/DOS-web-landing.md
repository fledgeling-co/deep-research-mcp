# DOS-web-landing — the one unclaimed surface

**Surface:** web
**Pipeline:** web-pipeline
**Priority:** P2
**Source:** DOS-launch-prep, which named it and declined to file it unilaterally

## What

The marketing landing page at `/`. Every other web route exists — `/devices`,
`/budgets`, `/runs`, `/claim`, `/pricing`, `/login`, and the public
`/r/<slug>` — and `/` does not.

## Why

`DOS-launch-prep` filled OVERVIEW, MARKETING-FEATURES and LAUNCH from the
commercial model, so the copy source exists. It stopped short of the page because
it needs a mock first, and this repo's rule is that a screen the mocks do not
carry gets mocked before it is built.

## Acceptance sketch

- A mock lands in `design/mocks/html/` and passes the contrast sweep in both
  themes before any page code.
- The page states the free path as prominently as the paid one — pairing to your
  own Mac is free for ever, and burying that misrepresents the product.
- Pricing matches `purchaseOffer` rather than restating numbers.
- No claim on the page lacks a source, per the site's own proof-desk discipline.

## Open questions

- Whether this lives in this repo or in `~/Dev/dossier-website`, which already
  serves the Dossier marketing site. Answering that is the first task.
