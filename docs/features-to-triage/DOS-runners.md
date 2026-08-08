# DOS-runners — the runner abstraction and skill install

**Surface:** macos
**Pipeline:** native / logic-only
**Priority:** P0
**Source:** owner ask (APPS-00 § macOS app)

## What

One seam behind which any of these executes a research job: the `claude` CLI on
opus-5 or sonnet-5 at effort high, `codex` on gpt-5.6-terra high, `cursor` on
grok-4.5 high, the Vercel AI SDK using the user's own key, or the Vercel `eve`
harness. The app also installs the `/dossier-report` skill into the Claude, Codex
and Cursor config locations so whichever runner is chosen already has it.

## Why

Depending on a signed-in CLI is a hard dependency on software we do not ship; the
AI SDK and eve paths exist so a user with neither can still run. The engine
already establishes that a binary's name on PATH is not its identity and that a
subscription already paid for beats a metered API balance — the app must inherit
both rules rather than re-deriving them.

## Acceptance sketch

- Each runner reports installed / signed-in / keyed independently, and an
  unavailable one stays visible with the reason stated.
- An ambiguous binary is never invoked (two vendors ship `grok`; Cursor reports a
  bare date and hash).
- The skill install is idempotent and detects an out-of-date installed copy.
- Choosing a runner that becomes unavailable mid-selection fails before spend.

## Open questions

- Whether model identity is probed at install (costs a round trip per CLI) or
  only on demand.
- What the app does when a CLI is signed in to a different account than expected.
