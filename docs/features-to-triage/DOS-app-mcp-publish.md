# DOS-app-mcp-publish — ship the app server, and close its wire

**Surface:** api
**Pipeline:** logic-only
**Priority:** P1
**Source:** deferred by DOS-app-mcp, which called DC-2 its highest-value item

## What

Three things that item deliberately left:

1. **Reconcile the run wire shape into `packages/contract`** now that
   `DOS-run-lifecycle` has landed. This was named the highest-value deferral.
2. **Publish `dossier-app-mcp` to npm**, which needs bundling or a published
   `@dossier/contract`.
3. **Host it in-process** from `apps/macos` and `apps/web`, so an agent on a
   machine with the app installed reaches it without a separate install.

## Why

The app server shipped against a run seam that was still being built in a sibling
worktree, so it degrades gracefully on a 404 rather than assuming a shape. That
was right at the time and is now stale: the shape exists and is merged, so the
seam should become a contract type like every other shared vocabulary here.

Publishing matters because the whole point of this server is that an agent can
drive the product — an unpublished server can only be driven by someone who
already has the repo.

## Acceptance sketch

- The run tools speak `packages/contract` types rather than a local shape.
- `npx dossier-app-mcp` works from a clean machine.
- A locally-hosted instance is reachable from a configured agent without npm.
- `create_research` still says it spends money and still carries
  `readOnlyHint: false`.

## Open questions

- Whether `@dossier/contract` is published or bundled. Publishing a second
  package has a maintenance cost; bundling duplicates the types in the tarball.
