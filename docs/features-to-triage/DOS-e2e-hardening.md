# DOS-e2e-hardening — the paths that are typechecked but never run

**Surface:** api · web · admin
**Pipeline:** web-pipeline
**Priority:** P2
**Source:** "could not verify" sections across DOS-admin, DOS-reports, DOS-cloud-sync

## What

Close the coverage holes every runner reported honestly rather than papering
over:

- **Mongo adapters run against a real MongoDB.** Every store's guarantees are
  carried by its memory implementation; the Mongo ones typecheck and follow the
  pattern and have never executed. This spans admin, runs, ledger, budgets,
  reports and sync.
- **A Blob token in CI**, closing the one end-to-end hole in report publishing —
  the 200 render. A test-only bypass was rejected because it would have weakened
  the SSRF guard, so 34 markup unit tests stand in.
- **The admin → api hop over a real network.** Both ends are unit-tested; the
  console has only ever been rendered against a fixture API.
- **Resend delivery**, for both the admin sign-in code and the export zip.
- **A Playwright suite for `apps/admin`**, which has 51 unit tests and rendered
  snapshots but no persisted e2e harness.

## Why

Each of these is a place where a green suite means less than it looks like it
means. They were reported as unverified rather than claimed, which is why they
are collectable here instead of being discovered in production.

## Acceptance sketch

- A docker-compose Mongo runs the store suites in CI, and at least one test per
  store asserts a real round trip rather than a typecheck.
- The 200 render of a published report is covered end to end.
- The admin console drives a live `apps/api` in at least one flow.
- Every "could not verify" line above either has a test or a stated reason it
  cannot.

## Open questions

- Whether CI exists at all for the apps. The engine's CI is release-only by
  design; the apps have no equivalent decision recorded.
