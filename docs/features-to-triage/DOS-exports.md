# DOS-exports — Files, downloads, zip by email

**Surface:** ios | macos | web | api
**Pipeline:** native / device-gated + web-pipeline
**Priority:** P2
**Source:** owner ask (APPS-00 § iOS / iPadOS app)

## What

Export a report as HTML or MD into the Files app or any app accepting those
types, download source and distilled MD from the web, or send the whole thing as
a zip by email via Resend.

## Why

A research report that can only be read inside our app is worth less than one a
user can put in their repo, their notes, or an email to a colleague. The engine
already treats a report as a portable artifact with a canonical identifier.

## Acceptance sketch

- Files-app export produces a file that opens correctly in a third-party editor.
- The zip contains HTML, source MD, distilled MD, and the source registry.
- Emailing goes only to the authenticated user's own address.
- Export works offline for reports already stored on device.

## Open questions

- Whether the zip includes the raw per-backend reports or only the merged one.
