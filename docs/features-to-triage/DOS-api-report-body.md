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

---

## What a first attempt established before it died

A runner reached the end of grounding on 12 August and lost its connection
mid-spec-write, having committed nothing. Its findings are recorded here so the
next attempt starts from them rather than re-deriving them:

1. **`apps/web` owns the report store**, and `loadArtifact` is the *single*
   availability-enforcing body loader — it leaves `url: null` unless the report
   is readable, so the retention rule lives in one place (CP §4 A01).
2. **No owner-scoped body route exists anywhere**, on `apps/api` *or* `apps/web`.
   Only the public `/r/<slug>/download/<kind>` serves a body today. This item is
   not moving a route between apps; it is the first one of its kind.
3. **A signed internal channel already exists in both directions** —
   `InternalSignatureGuard` / `INTERNAL_BILLING_SECRET` for web→api, and
   `HttpBudgetNotifier`'s HMAC for api→web to `/api/internal/budget-notice`. A
   new cross-app transport would be a second mechanism where one already works.

### And it corrected this brief

**Above, the brief asserts "a report belongs to a fleet". That is not what the
code does.** `ownedBy(owner)` in `apps/web/lib/reports/store.ts:22` returns
`{ deviceId, fleetId }`, and every query filters on **both** — so a report is
owned by one *device*, and a sibling Mac in the same fleet does not match it.
Confirmed independently at lines 216, 234, 257 and 431.

That is the feature's central decision, and it is settled here rather than left
to the runner:

**Read at fleet scope, as an explicit widening — never by loosening `ownedBy`.**
Fleet-wide readability *is* the product: dispatch to whichever Mac is awake, read
the result on the phone. A route that serves only the owning device does not
solve the problem this item exists for — the Mac's Reports section would still
be unable to read a report a sibling produced.

Two constraints ride on that, and neither is optional:

- **`ownedBy` keeps its current meaning** for every existing caller. Widening it
  in place silently widens writes, deletes and claims too. The read path states
  its own, looser predicate.
- **Fleet membership becomes a read boundary**, so it must be exactly as
  trustworthy as device identity is today. That is the security review for this
  item, and `DOS-mac-pairing-redeem` — landing the same round — is what decides
  how a device proves membership in the first place.
