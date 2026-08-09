# spec-DOS-ios-url-encoding — a path separator survives encoding on the phone

**Status:** In review · **Brief:** `docs/features-to-triage/DOS-ios-url-encoding.md`
**Surface:** iOS (+ the shared kit, + the Mac's call site) · native, **no new screen** · **Priority:** P1
**Branch:** `feature/DOS-ios-url-encoding` · **Base:** `ai/monorepo-and-design-contract`
**Deferred by:** `DOS-macos-progress`, which fixed the same defect on its own side
and left this one because it belongs to a sibling surface.

---

## 1. What this is

`apps/ios/Sources/App/Net/DossierAPI.swift:301` encodes an identifier destined for
a URL path with `.urlPathAllowed`. That set **permits `/`**, so an id containing
one is not escaped: it becomes a path separator and the request goes somewhere
other than the route intended. `apps/macos/.../ProgressTransport.swift:157` hit
this and narrowed the set; the phone still has the original.

The brief asks for the fix, a test, and — the part that is actually the value —
**a pin**, because both platforms build URLs for the same routes from the same
identifiers and nothing today asserts they agree.

## 2. The finding that makes this more than a one-line patch

Grounding the brief against Foundation, rather than against the reading of it,
turned up a **second defect on the same two lines**, and it changes the shape of
the fix.

`URL.appendingPathComponent` — which `build()` uses at
`DossierAPI.swift:230` — **re-encodes the percent sign of an escape that is
already there.** Measured, not recalled:

| id | today's URL | with only the character set narrowed |
|---|---|---|
| `../../v1/devices/me` | `…/v1/runs/../../v1/devices/me` | `…/v1/runs/..%252F..%252Fv1%252Fdevices%252Fme` |
| `a/b` | `…/v1/runs/a/b` | `…/v1/runs/a%252Fb` |
| `run 1` | `…/v1/runs/run%25201` | `…/v1/runs/run%25201` |

Three things follow.

1. **The one-line patch does not work.** Swapping the character set alone turns
   `a/b` into `%252F`, which the server reads as the literal five characters
   `a%2Fb` — a different wrong route, not a right one. It would have passed a
   unit test of the helper and shipped anyway. This is the concrete reason the
   brief was right that the value is the pin.
2. **The phone is already wrong for every id that needs escaping**, not only for
   `/`. Row three has no `/` in it and is broken today: `run 1` goes out as the
   literal text `run%201`.
3. **The Mac is right for a reason the phone does not share.** It assigns
   `components.percentEncodedPath` (`ProgressTransport.swift:134`), and that
   setter does not re-encode. So "escape it the way the Mac does" means adopting
   *both* halves — the narrowed set **and** the assembly — or the phone keeps a
   defect the Mac does not have.

## 3. Where the rule lives, and why

**Shared, in `packages/dossier-kit`.** Not copied.

The package's own header states the test: *"a platform-neutral library… the Mac
and the phone both need these rules"*. Both platforms already link it — iOS
through `apps/ios/project.yml:15`, macOS through `apps/macos/Package.swift:51`,
and `DossierRunLifecycle` names it as a target dependency. So the honest home is
`dossier-kit`, and copying the character set into a second file would be the third
copy of one sentence that `Package.swift:30-36` already argues against for the
budget rules.

The new file is `Sources/DossierKit/RoutePath.swift`: the encoding rule, and
beside it the **fixture table** that is the pin.

## 4. The pin

This repo already pins one language to another with a shared fixture table both
suites read (`packages/contract/src/*.fixtures.json`, read by `LedgerTests`,
`StatusContractTests` and their TypeScript counterparts). The pin here crosses
two Swift platforms rather than two languages, and both link the same module — so
the table is Swift values in `RoutePath`, read by **three** suites:

| Suite | What it asserts |
|---|---|
| `DossierKitTests/RoutePathTests` | The rule itself: each fixture encodes to its stated segment. |
| `DossierRunLifecycleTests/ProgressWireTests` | The **Mac's real URL** for each fixture. |
| `AppTests/NetworkingTests` | The **phone's real URL** for each fixture. |

Each platform asserts over its own *final URL*, never over the helper's return
value. That is what makes the pin bite: a surface that stops calling the shared
rule — or reintroduces `appendingPathComponent` — fails its own suite, which is
the drift the brief says nothing catches today.

## 5. The other direction, checked

The brief asks about query parameters. Checked across every Swift file:

- **There is no `.urlQueryAllowed` builder anywhere in the tree.** The named hole
  does not exist here. Both query builders — `DossierAPI.build` and
  `LanPairingHost.PairingPayload.uri` — go through `URLComponents.queryItems`,
  which Foundation escapes: measured, `b&c=d` → `cursor=b%26c%3Dd`. So `&` and
  `=` cannot break out of a value.
- **The residual Foundation gap is `+`**, which `queryItems` leaves alone and many
  servers decode as a space. It is **not reachable today**: the only query value
  the phone sends is the ledger cursor, and `encodeLedgerCursor`
  (`packages/contract/src/ledger.ts:492`) emits `base64url`, an alphabet with no
  `+` in it. `LanPairingHost`'s two values are validated before use
  (`PairingCode.isWellFormed`, `isPrivateLanHost`).

Decision: **assert the reachable property, change no behaviour.** A regression
test fixes `&`/`=` escaping so it is pinned rather than trusted to Foundation;
`+` is recorded here, not "fixed", because there is no defect to fix and adding
an escape the server does not expect would be a change with no failing case
behind it (CLAUDE.md: mention unrelated problems rather than fixing them).

## 6. Acceptance criteria

1. An id containing `/` cannot reach the network as a path separator, on either
   platform, asserted over the final URL.
2. An id containing `/` produces `%2F` — **not** `%252F`. Round-trip correct, not
   merely non-traversing.
3. An id that needs escaping but contains no `/` (`run 1`) is escaped exactly
   once. This fails today and is the regression the second defect leaves.
4. The reason the set is narrowed is recorded once, at the shared rule, in the
   words the Mac already used.
5. One fixture table, read by all three suites; each platform asserts its own
   final URL.
6. Bring-your-own-endpoint is preserved: a base URL served under `/api`, with or
   without a trailing slash, keeps its prefix (APPS-00).
7. `&` and `=` in a query value stay inside that value.
8. `packages/mcp` is untouched — 0 diff lines.

## 7. Assumptions

- **The server decodes `%2F` back to `/` in a path param.** Standard Nest/Express
  behaviour, and it is what makes criterion 2 the right target rather than
  rejection. Not verified against a live server in this run — no defect either
  way, since the alternative (a 404) is strictly better than today's silent
  route rewrite.
- **No live id contains `/` today.** Run ids are server-issued. This is a
  hole being closed before it is reachable, plus a real present bug (criterion 3)
  for ids needing any escape at all.
- **`percentEncoded` is private to `DossierAPI` and has two callers** (`run(id:)`,
  `stopRun(id:)`), both `v1/runs/…`. Grepped; there is no third.

## 8. Out of scope

- Changing the `+` behaviour of query values (§5).
- Any UI. This feature draws nothing: no mock describes a route, no state is
  added or removed, and a wrong route already surfaces through the existing
  `APIError.http` frame. Phase 1 (design representation) is a genuine no-op and
  is recorded as one rather than invented.
- `packages/mcp`, off limits this fleet.

---

## 9. Progress

**Status: ready to merge. Not merged — the fleet stops here.**

Four commits on `feature/DOS-ios-url-encoding`, in
`.worktrees/DOS-ios-url-encoding`, each committed as it went green.

| Criterion (§6) | Where it is asserted | Result |
|---|---|---|
| 1 · no separator reaches the network | both suites, over the final URL | met |
| 2 · `%2F`, not `%252F` | `testAnEscapedIdentifierIsNotEscapedASecondTimeByTheAssembly` | met |
| 3 · `run 1` escaped once | fixture row 3, both platforms | met — **this failed before** |
| 4 · one reason, in the Mac's words | `RoutePath.segment` doc comment | met |
| 5 · one table, three suites | `RoutePath.encodingFixtures` | met |
| 6 · endpoint prefix preserved | `testAnEndpointServedUnderAPathKeepsItsPrefix` | met, `/api` and `/api/` |
| 7 · `&`/`=` stay in the value | `testAQueryValueCannotBreakOutOfItsParameter` | met |
| 8 · `packages/mcp` untouched | `git diff --stat … -- packages/mcp` | 0 lines |

### Mutation evidence

Both halves of the fix were reverted independently against the new tests, which
is what makes §2 a measurement rather than a claim:

| what was reverted | what went out | tests |
|---|---|---|
| the character set | `/v1/runs/../../v1/devices/me` | 2 fail |
| the assembly | `/v1/runs/a%252Fb`, `run%25201` | 3 fail |
| neither | `/v1/runs/..%2F..%2Fv1%2Fdevices%2Fme` | pass |

The second row is the one that matters: it is what the one-line patch this brief
was written to prevent would have shipped, and it passes any test of the
encoding helper alone.

### Gates

| Gate | Result |
|---|---|
| `pnpm gate --force` | 19 successful, 19 total · **`Cached: 0 cached, 19 total`** |
| `pnpm kit:test` | Executed 290 tests, 0 failures |
| `pnpm typefaces:test` | Executed 21 tests, 0 failures |
| `pnpm macos:gate` | Executed 764 tests, 0 failures |
| `pnpm ios:gate` | Executed 75 tests, 0 failures — iPhone **and** iPad, `** TEST SUCCEEDED **` ×2 |
| `pnpm mcp:gate` | not run — 0 diff lines under `packages/mcp` |

### Lanes and deferrals

- **Codex: opted out** (`external-model-clis: off`). Every review lane in-family.
- **Design representation: a genuine no-op.** This feature draws nothing; no mock
  describes a route (§8). Recorded rather than invented.
- **Playwright acceptance: not applicable.** There is no browser surface. The
  acceptance harness for this surface is XCTest, and `ios:gate` runs its suite
  twice by construction.
- **Nothing deferred to a child.** The one item left unchanged is `+` in query
  values (§5), with the evidence that it is unreachable.
- **`LEDGER.md` untouched**, per the fleet's instruction.
