# DOS-pairing — device pairing and the fleet

**Surface:** macos | ios | web | api
**Pipeline:** web-pipeline + native / device-gated
**Priority:** P0
**Source:** owner ask (APPS-00 § Surfaces)

## What

A phone or iPad pairs to one or more Macs, and/or to a web account, by scanning a
QR code or typing a short code read aloud. Once paired, each client can see every
machine by name, whether it is reachable, and whether it is keyed — and can
dispatch a run to a named one. Macs are renameable from the Mac app.

## Why

This is the free tier and the product's whole shape: your machines do the work,
nothing is charged, and no account is required. Everything else is optional on
top of it. If pairing is not trivially easy the free path fails and the product
reads as a subscription with a local mode bolted on.

## Acceptance sketch

- A pairing code expires, and an expired code is refused with a reason.
- A renamed Mac shows its new name on every paired client without a re-pair.
- An unreachable machine is listed and dimmed, never dropped from the list.
- Dispatching to a machine that went offline between listing and dispatch fails
  with a stated reason and offers the reachable alternatives.
- Pairing works with no account and no network round trip to our servers where
  both devices are on the same LAN.

## Open questions

- Can the free tier pair peer-to-peer on the LAN with our servers only as a
  fallback relay? (APPS-00 open question 2.)
- Pairing-code entropy and rate limiting: a 9-character code read across a room
  is guessable if unbounded attempts are allowed.
