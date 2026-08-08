# LEDGER

One row per feature brief for the **Dossier client apps**. Ids are allocated here
and nowhere else.

`APPS-00-product-brief.md` is the master product brief, not a feature — it is the
record of what was asked for and the thing to re-read when a decision below looks
arbitrary. The `DOS-*` rows are its decomposition.

The engine's own fleet is separate and lives at
`packages/mcp/docs/features-to-triage/` with its own `LEDGER.md`. Do not mix
them.

| ID | Feature | Brief | Surface | Pri | Status |
|---|---|---|---|---|---|
| DOS-pairing | Device pairing and the fleet | [brief](DOS-pairing.md) | macos · ios · web · api | P0 | To triage |
| DOS-macos-shell | Menu bar and window, co-equal | [brief](DOS-macos-shell.md) | macos | P0 | To triage |
| DOS-keys-budgets | Provider keys and per-key budgets | [brief](DOS-keys-budgets.md) | macos · ios · web · api | P0 | To triage |
| DOS-runners | Runner abstraction and skill install | [brief](DOS-runners.md) | macos | P0 | To triage |
| DOS-run-lifecycle | Dispatch, progress, recovery | [brief](DOS-run-lifecycle.md) | all | P0 | To triage |
| DOS-reports | Storage, published URLs, downloads | [brief](DOS-reports.md) | web · api | P0 | To triage |
| DOS-app-mcp | The `dossier-app-mcp` package | [brief](DOS-app-mcp.md) · [spec](../specs/spec-DOS-app-mcp.md) · [plan](../plans/plan-DOS-app-mcp.md) | api · macos · web | P1 | In review |
| DOS-ledger | Balances, usage, legible transactions | [brief](DOS-ledger.md) · [spec](../specs/spec-DOS-ledger.md) · [plan](../plans/plan-DOS-ledger.md) | macos · web · api · contract (ios deferred) | P1 | In review |
| DOS-cloud-sync | Settings sync and account claiming | [brief](DOS-cloud-sync.md) · [spec](../specs/spec-DOS-cloud-sync.md) · [plan](../plans/plan-DOS-cloud-sync.md) | macos · web · api · contract | P1 | In progress |
| DOS-auth-billing | OTP, Stripe, StoreKit, one entitlement | [brief](DOS-auth-billing.md) · [spec](../specs/spec-DOS-auth-billing.md) · [plan](../plans/plan-DOS-auth-billing.md) | web · api · contract · dossier-kit (ios view deferred) | P1 | In review |
| DOS-widgets | Live Activities and widgets | [brief](DOS-widgets.md) | ios · macos | P1 | To triage |
| DOS-a11y-verification | The checks a machine could not make | [brief](DOS-a11y-verification.md) · [spec](../specs/spec-DOS-a11y-verification.md) · [plan](../plans/plan-DOS-a11y-verification.md) | all | P1 | In review |
| DOS-typefaces | The three faces are specified and absent | [brief](DOS-typefaces.md) · [spec](../specs/spec-DOS-typefaces.md) · [plan](../plans/plan-DOS-typefaces.md) | typefaces · macos · ios · web | P1 | In review |
| DOS-credits | Prepaid AI credits | [brief](DOS-credits.md) · [spec](../specs/spec-DOS-credits.md) · [plan](../plans/plan-DOS-credits.md) | contract · dossier-kit · api · web · macos (ios deferred) | P2 | In review |
| DOS-exports | Files, downloads, zip by email | [brief](DOS-exports.md) | ios · macos · web · api | P2 | To triage |
| DOS-admin | Support and abuse console | [brief](DOS-admin.md) · [spec](../specs/spec-DOS-admin.md) · [plan](../plans/plan-DOS-admin.md) | admin · api · web · contract | P2 | In review |
| DOS-icon-fidelity | Material pass on the corroboration mark | [brief](DOS-icon-fidelity.md) · [spec](../specs/spec-DOS-icon-fidelity.md) · [plan](../plans/plan-DOS-icon-fidelity.md) | design | P2 | In review |
| DOS-brand-assets | Retire the wax seal everywhere | [brief](DOS-brand-assets.md) · [spec](../specs/spec-DOS-brand-assets.md) · [plan](../plans/plan-DOS-brand-assets.md) | design · package | P2 | In review |
| DOS-launch-prep | Fill the scaffolded launch docs | [brief](DOS-launch-prep.md) · [spec](../specs/spec-DOS-launch-prep.md) · [plan](../plans/plan-DOS-launch-prep.md) | docs | P2 | In review |
| DOS-ios-shell | The iOS app: tabs, tokens, networking | [brief](DOS-ios-shell.md) | ios | P1 | To triage |

## Rough dependency order

`DOS-pairing` and `DOS-macos-shell` come first: nothing else is reachable
without a paired device and a shell to run in. `DOS-runners` and
`DOS-keys-budgets` gate `DOS-run-lifecycle`, which gates everything that
displays a run. `DOS-reports` can proceed in parallel because the published page
is independent of how the run was executed. `DOS-auth-billing` gates
`DOS-credits`. `DOS-admin` is last and needs paying users to be worth building.

## Status

**Nothing is implemented.** The design contract is complete — `design/DESIGN.md`,
the five mocks in `design/mocks/html/` (gated by design-review, 153 contrast
failures to 0), and the icon in `design/icon/` — and the app shells exist but
hold no product code. Every row above is at triage.

The fleet plan and its ledger of record are `../../ORCHESTRATOR.md`.
