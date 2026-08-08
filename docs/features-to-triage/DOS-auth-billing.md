# DOS-auth-billing — OTP, Stripe, StoreKit, one entitlement

**Surface:** web | ios | api
**Pipeline:** web-pipeline + native / device-gated
**Priority:** P1
**Source:** owner ask (APPS-00 § Commercial model)

## What

OTP sign-in and sign-up on the web, with no password anywhere. Stripe monthly /
quarterly / annual subscriptions on the web; StoreKit 2 subscriptions on iOS at a
price carrying +15% to absorb Apple's cut. Both paths reconcile to **one
entitlement** server-side.

## Why

Apple requires StoreKit for digital subscriptions consumed in-app, so iOS cannot
use the Stripe flow — but a user who subscribed on iOS must be entitled on the
web and vice versa, and must never be sold the same entitlement twice.

## Acceptance sketch

- Subscribing on iOS grants cloud access on the web without a second purchase.
- An already-entitled user is shown their status rather than a purchase button.
- A lapsed subscription degrades to the free tier — own Macs still work.
- Refunds and Apple's server notifications revoke entitlement.
- Pricing shown on iOS is the +15% figure and the web price is disclosed.

## Open questions

- Which side is the entitlement source of truth when both have an active sub.
- Whether annual/quarterly exist on both paths or web only.
