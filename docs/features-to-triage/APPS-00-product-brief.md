# APPS-00 — Dossier apps: product brief

**Status:** captured, not triaged. Source: owner, session 2026-08-08.
This is the master brief for the Dossier client surfaces. Per-feature briefs
(`APPS-01`…) are split out of it during triage; this file is the record of what
was asked for, and is the thing to re-read when a later decision looks arbitrary.

## One line

A control plane for Dossier deep research across macOS, iPhone/iPad and the web:
your keys and budgets in one place, your Macs doing the work, a report at a URL
when it lands — and the same thing in the cloud if you'd rather not run it
yourself.

## Surfaces

Four clients, all open source (MIT), all under the Dossier brand.

### 1. macOS app — menu bar *and* window, co-equal

The Mac is the keyholder and the executor. Everything else is a supplicant.

- **Keys and config** — set Dossier API keys (Gemini, Perplexity, OpenAI, xAI,
  Vercel), with links out to each provider's signup/console page so a new user
  can actually get one. Expose every configuration option Dossier itself
  supports, not a curated subset.
- **Balances and spend** — per-provider balance, spend to date, and the run
  ledger. **Budgets are set here** and enforced before a run starts.
- **AI credits** — for users who don't want to bring any keys, a purchasable
  credit balance that runs against our own provider accounts.
- **Live progress** of active research runs; a run is 4–60 minutes, so this is
  the app's resting state, not a transient.
- **Local notifications** when a run completes, fails, or asks a question.
- **Runner choice** — which engine executes the job:
  - `claude` CLI — opus-5 `high` or sonnet-5 `high`
  - `codex` CLI — gpt-5.6-terra `high`
  - `cursor` CLI — grok-4.5 `high`
  - Vercel AI SDK directly, using the user's Vercel key
  - the Vercel **eve** harness
  The point of the last two is that a user need not depend on a signed-in CLI.
- **Skill install** — installs the `/dossier-report` skill into the Claude,
  Codex and Cursor config locations, so whichever runner is chosen has it.
  (Note: the skill lives at
  `~/Dev/fledgeling-plugins/plugins/dossier-report/skills/dossier-report/`,
  not in `~/Dev/.claude/commands` as originally assumed.)
- **Device identity** — each Mac has a name, renameable here; paired phones see
  the name and whether that Mac is awake and keyed.
- **Accepts remote jobs** from paired iPhone/iPad, and answers back.
- **Cloud sync toggle** — when on, settings (keys, budgets, config, device
  names) sync to the cloud so they appear on iOS, iPadOS and every other paired
  Mac. When off, nothing leaves the machine.
- **Widgets** — Notification Centre and Desktop widgets carrying run state, the
  tightest budget, and the latest report. The **menu bar icon is the Mac's Live
  Activity**: it breathes while a run is live, and the popover is its expanded
  presentation.
- **Hosts the app MCP server** (see below).

### 2. iOS / iPadOS app

Separate iPad layout, not a stretched phone UI.

- **Pairing** — QR code or short pairing code links the phone to one or more
  Macs, and/or to a web account.
- **Fleet view** — which of your Macs are available, by name; pick one, or pick
  cloud (cloud is the default for subscribers).
- **Start a research run**, driven by `/dossier-report`'s clarifying questions;
  the questions arrive as **push notifications**.
- **Recent generations** — every run with an AI-generated title and a
  one-sentence summary; open, read, or export.
- **Export** — HTML/MD into the Files app or any app that takes those types; or
  a zip by email (Resend).
- **Access requires** either the user's own endpoint URL (self-hosted Dossier)
  or an App Store subscription. Pairing to your own Mac is free.
- **Live Activities and widgets** — a run in flight appears on the Lock Screen
  and in the Dynamic Island; Home Screen, Lock Screen and StandBy widgets carry
  run state, the tightest budget and the latest report; a Control Centre control
  starts a run. A 4–60 minute job's whole point is that you stop watching it, so
  these are where its status actually belongs. See `DOS-widgets`.

### 3. Web app

Everything the Mac app does, executed in **Vercel Sandbox** with the user's
supplied API keys (which are therefore stored server-side, in the DB — this is
the one place keys leave the user's machine, and it must be stated plainly in
the UI).

- **OTP sign-in / sign-up.**
- **Stripe subscription** — monthly / quarterly / annual, priced to cover
  Vercel Sandbox cost rather than to profit.
- **Connect** a Mac or phone by QR or pairing code.
- **Serves the report URLs** — `/dossier-report`'s generated HTML report is
  published at a unique URL; the source MD and the distilled report are
  downloadable from it.
- **Account linking** — a user who has been running anonymously (reports stored
  against a unique id the apps pair against) can later create an account and
  claim those reports.
- **Hosts the app MCP server.**

### 4. API + admin

- **API** — pairing, device registry, job queue and dispatch, settings sync,
  push fan-out, blob orchestration, Stripe and StoreKit webhooks.
- **Admin** — allowlisted console for subscriptions, abuse and support.

## The app MCP server

A **second** MCP server, published separately as `dossier-app-mcp`, layered
*above* the existing Dossier MCP and also served from inside the web app and
the Mac app. Where the Dossier MCP exposes research primitives, this one
exposes **app actions**. It takes a **configurable cloud URL**, so it can point
at our cloud, at a self-hosted deployment, or at localhost.

Its contract, stated concretely:

- **create a new research run** — the primary verb
- return the **Dossier web app URL** for the generated report
- return **each available MD file** (source and distilled), individually
- return **any errors**
- return **any budget issues** — a run blocked or degraded by a budget must say
  so in the tool result, not fail opaquely

Read operations follow: fleet state, run status, budgets and usage, credits.

This is what lets an agent drive the product rather than only the research
engine.

## Budgeting

Comprehensive, and **per key** — not one global cap.

- Every API key carries **its own budget**. A user with four provider keys has
  four independent budgets, each with its own spend, limit and period.
- Usage is tracked against each key continuously, and the current position is
  shown on **all three clients** — Mac, web and iPhone/iPad — not only where it
  was configured.
- **Warnings go out on approach, not only on breach**, over two channels:
  **Resend** email and **push notification**. Threshold behaviour is part of
  the spec, not a constant to be guessed at during implementation.
- A budget that would be exceeded blocks the run *before* spend, and the reason
  surfaces through the app MCP server's result (see above) as well as the UI.

### The ledger is legible

Every client — Mac, web, iPhone, iPad — shows **balance, usage and the
transaction list**. A transaction is never a bare amount and a timestamp: each
row is labelled with the **AI-generated title and one-line summary of the
research run that incurred it**, so a user reading their spend sees what they
bought rather than an opaque debit.

That means the title/summary generation is on the critical path for billing
display, not only for the reports list — a run must carry a human label from
the moment it costs anything.

## Storage

- Reports (HTML + MD, source and distilled) go to **Vercel Blob**.
- The DB holds every generated report against a **unique id that the apps pair
  against**, with no account required. Accounts are an upgrade, not a
  precondition.

## Commercial model

| Path | Cost |
|---|---|
| Pair to your own Mac(s), your own keys | free |
| Bring your own hosted Dossier endpoint URL | free |
| Cloud execution, from iOS/iPadOS | App Store subscription (StoreKit 2) |
| Cloud execution, from the web | Stripe subscription |
| Don't want to manage keys at all | purchasable AI credits — **cloud subscribers only** |

**App Store pricing carries +15% over the web price**, to absorb Apple's cut.
The two subscription paths must therefore differ in price while reconciling to
**one entitlement** server-side: a user who subscribes on iOS is entitled on the
web and vice versa, and the app must never sell the same entitlement twice.

Apple requires StoreKit for digital subscriptions consumed in-app, so iOS
cannot use the Stripe flow. See `references/apple-commercialization.md` in the
create-swe-project skill for the IAP-vs-direct rules, including the
external-purchase-link entitlements and their regional variability.

**Credits are gated to cloud subscribers.** A free user running on their own
Mac with their own keys has no credit balance and no way to add one — credits
exist because we are fronting provider spend, which only happens in the cloud.

## Design

**Mock every surface before building any of it** — macOS, iOS, iPadOS, web.
`DESIGN.md` bootstraps from the measured computed styles of
`https://dossier.fledgeling.app` so the apps read as the same family as the
existing site.

**A new app icon is required.** The existing one is rejected.

## Learnings carried from `~/Dev/claude-lifeline`

lifeline solves a structurally identical problem — a native macOS surface over
long-running, failure-prone background work — and its architecture is the one
to copy:

- **The UI is thin and holds no state.** lifeline's menubar app *reads*
  `~/.lifeline/status.json` (written atomically by the daemon) and *writes*
  intent files to `~/.lifeline/intents/<ts>-<uuid>.json`, consumed on the
  daemon's next tick. It never touches ledgers or journals, so a wedged or
  killed UI cannot corrupt the work. Do the same here: the Mac UI must not be
  able to damage an in-flight research run.
- **launchd** plists per component (daemon / gateway / menubar / watcher).
- **Mock-first** — lifeline's Swift file cites `design/menubar/mock.html` as its
  design reference.
- **Failure handling is the product.** lifeline's measured finding — 61% of
  workflow runs quietly lost at least one agent, 39% of agents died, and every
  cause but one was *temporary* — applies directly to 4–60 minute research runs
  driven through CLIs. Retry with backoff, park on usage caps and resume when
  capacity frees, auto-pause offline and resume on reconnect. A run that
  reports "completed" having lost work is the failure mode to design against.

## Open questions for triage

1. Repo shape — how the client apps live alongside the published npm package
   without breaking `npx dossier-research-mcp`. (Decision pending; see
   `docs/` ADR once taken.)
2. Whether the free tier's Mac↔phone pairing needs our servers at all, or can
   run peer-to-peer on the LAN with the cloud only as a fallback relay.
3. Anonymous-report retention: how long an unclaimed report id lives.
4. Whether the app MCP server is one package with two transports, or two.
