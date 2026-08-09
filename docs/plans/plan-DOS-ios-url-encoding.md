# plan-DOS-ios-url-encoding

**Spec:** `docs/specs/spec-DOS-ios-url-encoding.md` · **Tier:** Small
**Branch:** `feature/DOS-ios-url-encoding` · **Worktree:** `.worktrees/DOS-ios-url-encoding`
**Codex:** opted out (`external-model-clis: off`) — every review lane runs in-family.

Four slices, each committed as it goes green.

---

## Slice 1 — the shared rule and its fixture table

**New:** `packages/dossier-kit/Sources/DossierKit/RoutePath.swift`

```
public enum RoutePath {
    public static func segment(_ value: String) -> String   // urlPathAllowed minus "/"
    public static let encodingFixtures: [Fixture]           // raw → encoded
    public struct Fixture { let raw, encoded, note }
}
```

The doc comment carries the Mac's reason **verbatim** — it moves here rather than
being paraphrased, so the sentence exists once (spec §6.4).

Fixtures, chosen so each proves something distinct:

| raw | encoded | what it proves |
|---|---|---|
| `../../v1/devices/me` | `..%2F..%2Fv1%2Fdevices%2Fme` | the traversal the brief names |
| `a/b` | `a%2Fb` | a plain separator |
| `run 1` | `run%201` | escaping with **no** `/` — the second defect |
| `a?b` | `a%3Fb` | a query introducer cannot start a query |
| `a#b` | `a%23b` | a fragment introducer |
| `run-1` | `run-1` | the negative control: an ordinary id is untouched |

**New:** `packages/dossier-kit/Tests/DossierKitTests/RoutePathTests.swift` — the
table, plus the explicit assertion that `/` is absent from the allowed set while
`CharacterSet.urlPathAllowed` still contains it (the fact the fix turns on).

Gate: `pnpm kit:test`.

## Slice 2 — the Mac delegates

`apps/macos/Sources/DossierRunLifecycle/Host/ProgressTransport.swift`

`pathSegment` becomes a one-line forward to `RoutePath.segment`, its reason
comment pointing at the shared rule rather than restating it. `DossierRunLifecycle`
already depends on `DossierKit` — no manifest change.

`apps/macos/Tests/DossierRunLifecycleTests/ProgressWireTests.swift` — add a
fixture-driven test asserting the Mac's **final URL** per fixture is
`https://example.test/v1/runs/<encoded>/progress`. The existing
`testARunIdCannotRewriteTheRoute` stays: it asserts the security property in its
own words and the new one asserts exact equality.

Gate: `pnpm macos:gate`, grepping `Executed [0-9]+ tests`.

## Slice 3 — the phone: both halves

`apps/ios/Sources/App/Net/DossierAPI.swift`

1. `percentEncoded` → `RoutePath.segment` (delete the local helper; `DossierKit`
   is already imported).
2. **`build()` stops using `appendingPathComponent`** and assembles with
   `percentEncodedPath`, the way the Mac does — otherwise the narrowed set yields
   `%252F` (spec §2). Preserve the existing base-path handling for a
   bring-your-own endpoint under `/api`, with and without a trailing slash.

Everything else in `build()` is untouched: same header site, same timeout, same
`queryItems` assignment, same `.malformed` on an unbuildable URL.

`apps/ios/Tests/AppTests/NetworkingTests.swift` — add:

- the same fixture loop over the phone's final URL, for `run(id:)` **and**
  `stopRun(id:)` (the second proves the suffix survives);
- `%252F` asserted absent — the assertion the one-line patch would fail;
- the two endpoint-prefix cases (`/api`, `/api/`);
- the query assertion: `&`/`=` stay inside a value (spec §7).

Gate: `pnpm ios:gate`.

## Slice 4 — full evidence

`pnpm gate --force` (assert `Cached: 0 cached`, not the task count),
`pnpm swift:gate`, and `git diff --stat` proving `packages/mcp` is 0 lines.
`pnpm mcp:gate` is not run: nothing under `packages/mcp` changes, and the fleet
treats a diff there as a violation to investigate rather than a gate to pass.

## Risks

- **The `build()` change is the only behavioural one.** Mitigated by asserting the
  endpoint-prefix cases both ways, which is the property `APPS-00` cares about.
- **A stale Swift object file fails the LINK, not the compile.** If a failure
  appears in a file this branch never touched, clear the build directory before
  diagnosing.
- No rebase mid-run; the orchestrator rebases at merge time.
