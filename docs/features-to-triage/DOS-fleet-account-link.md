# DOS-fleet-account-link — the screen that calls the endpoint

**Surface:** web · macos
**Pipeline:** web-pipeline
**Priority:** P2
**Source:** deferred by DOS-auth-billing, which owns the endpoint

## What

The UI for linking a device fleet to an account. `POST /v1/billing/link` and its
adoption path exist and are tested; **no screen calls them.**

## Why

`DOS-auth-billing` built and tested the link, then noted that no surface invokes
it and that it owns the endpoint while `DOS-cloud-sync` should consume it rather
than defining a second one. Without a screen, an anonymous user who subscribes
cannot attach their existing paired Macs to the account they just paid for.

This is also what unblocks budget notices: they currently resolve recipients via
claimed reports and report `unaddressable: true`, because there is no direct
fleet-to-account link to follow.

## Acceptance sketch

- A signed-in user can attach an unlinked fleet and see it in their account.
- Linking is idempotent and cannot attach a fleet already owned elsewhere.
- After linking, a budget notice resolves a recipient rather than reporting
  `unaddressable`.
- Exactly one link endpoint exists — consume `DOS-auth-billing`'s, never a second.

## Open questions

- What happens to reports already claimed against the device id.
