# DOS-ios-url-encoding — a path separator survives encoding on the phone

**Surface:** ios · **Priority: P1** · Named by `DOS-macos-progress`, which fixed
the same defect on its own side and left this one because it belongs to a sibling
surface.

## The ask

`apps/ios/Sources/App/Net/DossierAPI.swift:301` encodes a path component with
`.urlPathAllowed`. That character set **permits `/`**, so an identifier
containing one is not escaped — it becomes a path separator and the request goes
somewhere other than the route intended.

The macOS side hit this and fixed it: `ProgressTransport.swift:153` narrows the
set and carries a comment saying exactly why. The phone still has the original.

## Why it is worth a brief rather than a one-line patch

The value is the pin, not the character set. Both platforms now build URLs for
the same routes from the same identifiers, and nothing today asserts they agree.
A one-line change fixes today's phone and leaves the next one free to drift.

## What "done" looks look like

- The phone escapes a path component the way the Mac does, with the same reason
  recorded in the same words.
- A test that would fail on the old set — an identifier containing `/`, and the
  other reserved characters `.urlPathAllowed` lets through.
- Prefer sharing the rule over copying it, if `dossier-kit` is the honest home
  for it. Say which you chose and why.
- Check the other direction while you are here: any query-parameter builder using
  `.urlQueryAllowed` has the same class of hole with `&` and `=`.

## Read first

`apps/macos/Sources/DossierRunLifecycle/Host/ProgressTransport.swift` around
line 150 — the fix and its reasoning — and `apps/ios/Sources/App/Net/DossierAPI.swift`.
