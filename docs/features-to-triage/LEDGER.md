# LEDGER

One row per feature brief for the **Dossier client apps**. Ids are allocated here
and nowhere else.

`APPS-00-product-brief.md` is the master product brief, not a feature — the
record of what was asked for, and the thing to re-read when a decision below
looks arbitrary.

The engine's own fleet is separate: `packages/mcp/docs/features-to-triage/` with
its own `LEDGER.md`. Do not mix them.

**Status here is derived from merge commits, never from a runner's report.** This
file drifted through the first fleet — conflict resolutions kept taking whichever
side of a row a branch happened to carry, so merged items still read "To triage"
and half the rows disagreed with `git log --merges`. Rewritten against the merge
history on 9 August 2026. If it drifts again, rebuild it the same way rather than
patching rows.

## Shipped — waves 1 to 5, all merged into `ai/monorepo-and-design-contract`

| ID | Feature | Brief | Merge |
|---|---|---|---|
| DOS-macos-shell | Menu bar and window, co-equal | [brief](DOS-macos-shell.md) | `880bb3c` |
| DOS-pairing | Device pairing and the fleet | [brief](DOS-pairing.md) | `d66163d` |
| DOS-reports | Storage, published URLs, downloads | [brief](DOS-reports.md) | `c91016b` |
| DOS-keys-budgets | Provider keys and per-key budgets | [brief](DOS-keys-budgets.md) | `a4f5527` |
| DOS-runners | Runner abstraction and skill install | [brief](DOS-runners.md) | `33c9ae4` |
| DOS-run-lifecycle | Dispatch, progress, recovery | [brief](DOS-run-lifecycle.md) | `21c63ca` |
| DOS-app-mcp | The `dossier-app-mcp` package | [brief](DOS-app-mcp.md) | `69c785b` |
| DOS-ledger | Balances, usage, legible transactions | [brief](DOS-ledger.md) | wave 3 |
| DOS-widgets | Live Activities and widgets | [brief](DOS-widgets.md) | wave 3 |
| DOS-auth-billing | OTP, Stripe, StoreKit, one entitlement | [brief](DOS-auth-billing.md) | wave 4 |
| DOS-cloud-sync | Settings sync and account claiming | [brief](DOS-cloud-sync.md) | wave 4 |
| DOS-credits | Prepaid AI credits | [brief](DOS-credits.md) | wave 4 |
| DOS-exports | Files, downloads, zip by email | [brief](DOS-exports.md) | wave 4 |
| DOS-admin | Support and abuse console | [brief](DOS-admin.md) | wave 5 |
| DOS-a11y-verification | The checks a machine could not make | [brief](DOS-a11y-verification.md) | `8b3641d` |
| DOS-icon-fidelity | Material pass on the mark | [brief](DOS-icon-fidelity.md) | wave 5 |
| DOS-brand-assets | Retire the wax seal everywhere | [brief](DOS-brand-assets.md) | wave 5 |
| DOS-launch-prep | Fill the scaffolded launch docs | [brief](DOS-launch-prep.md) | wave 5 |
| DOS-typefaces | The three faces, bundled and self-hosted | [brief](DOS-typefaces.md) | wave 5 |

Specs and plans for these are in `../specs/` and `../plans/` (19 each).

## Remaining — the deferred children, swept out of runner reports

Every row below was named as deferred by an item that shipped. They were living
only in workflow output, which is the reason they are here.

| ID | Feature | Brief | Surface | Pri | Status | Deferred by |
|---|---|---|---|---|---|---|
| DOS-cli-spawn | Actually run the CLI | [brief](DOS-cli-spawn.md) | macos | **P0** | In review | DOS-runners, DOS-run-lifecycle |
| DOS-ios-shell | The iOS app: tabs, tokens, networking | [brief](DOS-ios-shell.md) | ios | **P0** | To triage | six items deferred their iOS surface to it |
| DOS-push-transport | The wire under every notification | [brief](DOS-push-transport.md) | api · ios · macos | P1 | To triage | DOS-widgets, DOS-run-lifecycle, DOS-keys-budgets |
| DOS-run-persistence | Cloud runs that survive a restart | [brief](DOS-run-persistence.md) | api | P1 | To triage | DOS-run-lifecycle |
| DOS-key-vault | The producer `held-in-cloud` never had | [brief](DOS-key-vault.md) | api | P1 | To triage | DOS-cloud-sync, DOS-keys-budgets |
| DOS-macos-reports | The Mac's Reports section | [brief](DOS-macos-reports.md) | macos | P1 | To triage | DOS-exports |
| DOS-app-mcp-publish | Ship the app server, close its wire | [brief](DOS-app-mcp-publish.md) | api | P1 | To triage | DOS-app-mcp |
| DOS-fleet-account-link | The screen that calls the endpoint | [brief](DOS-fleet-account-link.md) | web · macos | P2 | To triage | DOS-auth-billing |
| DOS-web-landing | The one unclaimed surface | [brief](DOS-web-landing.md) | web | P2 | To triage | DOS-launch-prep |
| DOS-e2e-hardening | Paths typechecked but never run | [brief](DOS-e2e-hardening.md) | api · web · admin | P2 | To triage | DOS-admin, DOS-reports, DOS-cloud-sync |
| DOS-env-hygiene | Small, real, each found in passing | [brief](DOS-env-hygiene.md) | web · api | P2 | To triage | DOS-reports, DOS-auth-billing |

## The two that matter most

**`DOS-cli-spawn` — the product cannot currently run research.** The execution
seam and the recovery engine both stop at the same line: the engine *returns
actions* rather than spawning. That was a deliberate testability decision — it is
why the whole recovery loop is asserted with no subprocess, no network and no
clock — and it leaves exactly one adapter between this product and its purpose.

*Adapter built and in review* (`docs/specs/spec-DOS-cli-spawn.md`,
`docs/plans/plan-DOS-cli-spawn.md`). A dispatched run now spawns a real child in
its own process group and its output reaches the terminal block. What still
stands between the UI and a research run is a **host process** — something that
calls `tick()` on a timer and turns a `startResearch` intent into a
`StartRequest`. Filed by that item as `DOS-run-host`.

**`DOS-ios-shell` — `apps/ios` is one `App.swift`.** Six shipped items deferred
their iOS surface to a host that does not exist: the Spend tab, the Credits
screen, the paywall, the reports list and reader, synced settings, and the app
that would own the Live Activity. The rules and types they need are built and
tested in `DossierKit`; what is missing is the app around them.

## Dependency order

`DOS-cli-spawn` first — nothing else changes whether the product works at all.
`DOS-ios-shell` next, because it unblocks six deferred surfaces at once, with
`DOS-push-transport` alongside it. `DOS-run-persistence`, `DOS-key-vault`,
`DOS-macos-reports` and `DOS-app-mcp-publish` are mutually independent.
`DOS-fleet-account-link` unblocks budget-notice delivery. The rest is cleanup.

The fleet plan and its ledger of record are `../../ORCHESTRATOR.md`.
