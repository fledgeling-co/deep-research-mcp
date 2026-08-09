# DOS-macos-settings-wires — three built surfaces with no way in

**Surface:** macos · **Priority: P2** · Deferred by `DOS-fleet-account-link`,
`DOS-key-vault` and `DOS-app-mcp-publish`.

## The ask

Three features each finished their macOS work except the call site, because the
Settings surface was held by a live sibling at the time. Each is a small, known
piece of wiring — and each is currently a capability the Mac has and cannot
reach.

1. **Fleet linking.** `DOS-fleet-account-link` built and tested the model; the
   Settings row needs `DOS-macos-shell`'s networking. Deferred with that reason.
2. **Vault deposit.** `DOS-key-vault` built the server side and the disclosure
   text. The Mac has no deposit flow — and note its constraint: the disclosure
   surface is not in the macOS mock, and in this repo a mock precedes a build.
   Draw it first.
3. **The app-MCP supervisor.** `DOS-app-mcp-publish` shipped `AppMCPHostPlan` and
   `AppMCPHostSupervisor`, complete and tested, spawning through the existing
   `ProcessSpawning` seam. Its own report says the call site is one line behind a
   Settings toggle and app lifecycle.

## What "done" looks like

- Each capability is reachable from Settings, and each says what it does before
  it does it — the vault deposit especially, whose disclosure is the feature.
- The mock is updated first where no frame exists, following the repo's rule and
  the precedent of `DOS-ledger`, `DOS-credits` and `DOS-key-vault`, which all
  appended frames rather than adding files.
- `ShellStore`'s discipline holds: the shell reads status and writes intents. A
  toggle that spawns a process directly is a UI that can hang on a wedged binary.
- Design rules bind as always: one proof-red filled moment per viewport, and the
  dark terminal block only where a run actually executes — Settings is not that.

## Read first

The three specs above (§9 in each), `apps/macos/Sources/AppMain/ShellStore.swift`,
and `design/mocks/html/dossier-macos-mock.html`.
