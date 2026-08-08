# DOS-admin — support and abuse console

**Surface:** admin
**Pipeline:** web-pipeline
**Priority:** P2
**Source:** owner ask (module selection: api + admin)

## What

An allowlisted console on its own subdomain and its own trust domain: look up an
account, see its subscription and entitlement state across Stripe and StoreKit,
see sandbox usage, and handle abuse.

## Why

Once there are paying users, support questions arrive that need answering without
a database client. Sandbox cost is the thing the subscription exists to cover, so
runaway usage needs to be visible before it is a bill.

## Acceptance sketch

- Admin auth is a separate secret and audience from user auth (BP §9.5).
- Every action is written to an audit log with the acting admin.
- A non-allowlisted email cannot reach any admin route.
- No provider key material is ever rendered, even to an admin.

## Open questions

- Whether admins can act on behalf of a user, and what that is logged as.
