# DOS-api-report-body — no route serves a report's text

**Surface:** api (+ macos, ios readers) · **Priority: P0** · Deferred by
`DOS-macos-reports` (§9.1), `DOS-ios-shell` (§11.2) and `DOS-app-mcp-publish`.

## The ask

`apps/api` has no route that returns a report's body. Two readers are built and
both degrade to a stated empty state because of it:

- The Mac's Reports section renders reports **this Mac holds** and says plainly
  when it does not hold one. A report produced on another machine in the fleet is
  listed and unreadable.
- The iOS reader renders a cached bundle and states when there is none.

Both were correct to stop there — a reader that invents a body is worse than one
that admits it has none — and both named the same missing route.

## What "done" looks like

- One route serves a report body, and the two readers plus `dossier-app-mcp` all
  use it. A second body path is the duplicate-table failure this fleet arbitrated
  once already.
- Authorisation is the interesting half, not the transport. A report belongs to a
  fleet; a device credential proves fleet membership; a *published* report has a
  public URL and different rules. State which of the three a request is on, and
  never let the public path read an unpublished body.
- Truncation is stated, not silent. `packages/app-mcp` already clamps and sets a
  note exactly when it truncated — the same contract, not a second one.
- Retention is enforced at read time today (`DOS-reports`). An expired report
  must not become readable through a new route.

## Read first

`spec-DOS-macos-reports.md` §9 · `spec-DOS-ios-shell.md` §3 D8, §11.2 ·
`spec-DOS-reports.md` for retention and the published-URL rules ·
`packages/app-mcp/src/reports.ts` for the truncation contract to reuse.
