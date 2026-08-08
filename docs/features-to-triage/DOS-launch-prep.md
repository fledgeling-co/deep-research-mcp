# DOS-launch-prep — fill the scaffolded launch docs

**Surface:** web
**Pipeline:** web-pipeline
**Priority:** P2
**Source:** slipway scaffold left these as templates, 2026-08-08

## What

Four documents exist as empty scaffolds and are currently misleading, because a
template reads as a filled document to anyone skimming:

- `OVERVIEW.md` — what the product is, for whom, and the wedge
- `docs/MARKETING-FEATURES.md` — the feature set as buyers see it, plus the
  pricing recommendation
- `docs/LAUNCH.md` — domain availability, legal pages, App Store kit, analytics
  event schema
- `SETUP-NEXT-STEPS.md` — the manual steps nobody has run yet

## Why

The commercial model is already decided in `APPS-00` — free on your own Macs,
subscription for cloud, +15% on the App Store, credits gated to subscribers — so
these documents have a source to be written from rather than invented.

## Acceptance sketch

- Each document either carries real content or is deleted; none stays a template.
- Pricing in `MARKETING-FEATURES.md` reconciles with `DOS-auth-billing`.
- The App Store kit names a shot list drawn from the existing mocks.
- `SETUP-NEXT-STEPS.md` distinguishes steps that were run from steps still open.

## Open questions

- Domain: the apps assume `app.dossier.fledgeling.app`, which does not resolve
  today — `dossier.fledgeling.app` itself did not resolve on 8 August 2026.
  Confirm the subdomain plan before writing it into launch copy.
