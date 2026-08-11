# DOS-mac-networking — the Mac has intents nothing performs

**Surface:** macos · **Priority: P0** · **Depends on `DOS-mac-pairing-redeem`.**
Deferred by `DOS-macos-settings-wires` (§8, rows 1 and 4), `DOS-macos-credential`
(§8, row 3), `DOS-macos-progress` (§12.1) and `DOS-push-transport` (§9.1).

## The ask

Four features each cut the same seam and stopped at the same line: `apps/macos`
records an intent and has **no networking path** to perform it. `IntentRouter`
consumes `attachFleet`, `depositKey` and `revokeKey` and names their owners; the
progress reporter is written and dormant; `StatusSnapshot.account` and `.vault`
are read and rendered by the shell and written by nobody.

With a credential in the store, every one of these becomes an HTTP call.

1. `attachFleet` → the fleet-account link endpoint `DOS-fleet-account-link` built.
2. `depositKey` / `revokeKey` → the vault `DOS-key-vault` built. **The macOS mock
   draws no deposit surface** — that frame is part of this item, and it comes
   before the code.
3. `POST /v1/runs/:id/progress` → the reporter `DOS-macos-progress` built. Until
   this lands, a run executing on a Mac updates the phone's Live Activity only at
   start, question and stop.
4. Populating `StatusSnapshot.account` and `.vault` from what those calls return.

## What "done" looks like

- **One networking path, not four.** Four features deferred to "the Mac's
  networking path" as if it were a single thing; building four is how a Mac ends
  up with four ways to attach a credential to a request.
- Every call reads the credential from the store and attaches it in exactly one
  place, with the negative controls `DOS-app-mcp` used: a failure path that leaks
  it is a test failure.
- A call that fails leaves the intent legible rather than silently dropped — the
  `Attention` row `DOS-run-attention` builds is the home, if it lands first.
- Deposit discloses what leaves the Mac before it leaves. `DOS-key-vault`'s own
  refusal copy is the register to match.
- The Mac stays useful with no network. Offline is the product's free tier, not
  an error state.

## Read first

`spec-DOS-macos-settings-wires.md` §8 · `spec-DOS-macos-credential.md` §8 ·
`spec-DOS-macos-progress.md` §5, §12 · `spec-DOS-key-vault.md` "Deferred, and
why" · `spec-DOS-fleet-account-link.md` §13.
