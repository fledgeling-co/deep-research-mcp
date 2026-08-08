# DOS-cloud-sync — settings sync and account claiming

**Surface:** macos | ios | web | api
**Pipeline:** web-pipeline
**Priority:** P1
**Source:** owner ask (APPS-00 § macOS app, § Storage)

## What

An opt-in toggle. On, settings — keys, budgets, config, device names — sync to the
account and appear on iOS, iPadOS and every other paired Mac. Off, nothing leaves
the machine. Separately, a user who has been running anonymously can create an
account and claim the reports stored against their device id.

## Why

Multi-device is the point of pairing, and re-entering four API keys on each Mac is
the friction that stops people using the second one. But keys are the most
sensitive thing here, so sync must be a decision the user makes rather than a
default they discover.

## Acceptance sketch

- With sync off, no key material appears in any network request.
- Turning sync on states plainly what will be uploaded, before it uploads.
- A claimed report set moves to the account and remains readable at its old URL.
- Two Macs editing the same budget converge on one value with a stated rule.

## Open questions

- Conflict resolution: last-write-wins, or per-field merge.
- Whether keys sync end-to-end encrypted, and if so where the key is derived.
