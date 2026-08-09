# DOS-macos-credential — the Mac has no device credential

**Surface:** macos · **Priority: P0** · Deferred by `DOS-macos-progress`,
`DOS-macos-settings-wires` and `DOS-app-mcp-publish`.

## The ask

`DOS-pairing` shipped pairing and the fleet, and never landed a **Mac-side reader
for the resulting device credential**. Three shipped features are dormant because
of it, each with a seam already cut and waiting:

1. **Progress reporting.** `CloudProgressTransport` is built, tested and has never
   made a request — there is no credential to authenticate with.
2. **Agent mode.** `AppMCPHostController`'s `hostSettings` closure returns `nil`
   with a comment saying pairing owns where a credential would live.
3. **Vault deposit and the account row** write intents that the cloud half cannot
   act on for the same reason.

None of these is broken. All three are switched off at the same missing part.

## What "done" looks like

- One reader, one storage decision, used by all three seams. Three storage
  choices would be this repo's "two device tables" mistake with a credential
  attached.
- The Keychain is the obvious home; say why in the spec rather than assuming it,
  and state what happens when the credential is absent, stale, or rejected.
- `ShellStore`'s rule holds: the shell reads status and writes intents. A reader
  is not a network call.
- A 401 has one meaning and one handler. `CloudProgressTransport` already
  silences its reporter on 401 — do not add a second policy.
- Unpairing removes it, and the surfaces fall back to the sentences they already
  render for "no credential".

## Read first

`spec-DOS-pairing.md` (which owns the vocabulary), `spec-DOS-macos-progress.md`
§5 and §12.1, `spec-DOS-macos-settings-wires.md` (the `hostSettings` seam),
`apps/macos/Sources/AppMain/ShellStore.swift`.
