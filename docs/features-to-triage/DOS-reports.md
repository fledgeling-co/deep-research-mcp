# DOS-reports — storage, published URLs, downloads

**Surface:** web | api
**Pipeline:** web-pipeline
**Priority:** P0
**Source:** owner ask (APPS-00 § Storage)

## What

Finished reports go to Vercel Blob. Each gets a unique public URL served by the
web app, carrying the generated HTML report, with the source MD and the distilled
MD downloadable from it. Reports are stored against a unique id the apps pair
against, with no account required.

## Why

The URL is what every other client links out to and what the app MCP server
returns; it is the product's shareable artifact. Storing against a device id
rather than a user id is what makes an account an upgrade rather than a
precondition.

## Acceptance sketch

- A published report is readable with no session and no account.
- Source MD and distilled MD download as distinct files with correct types.
- An unclaimed report id survives the app being reinstalled on the same device.
- Report URLs are unguessable.
- The page states the citation caveat: "live" means the URL resolves, not that
  the source supports the claim.

## Open questions

- Retention for unclaimed anonymous reports (APPS-00 open question 3).
- Whether a published URL can be revoked, and what the reader sees if so.
