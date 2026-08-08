# Dossier — Overview

> Keep this current (CLAUDE.md rule): it is the product's source of truth for positioning and scope, and the grounding for `docs/MARKETING-FEATURES.md`, the feature briefs, and the marketing site. Claims marked *(research)* must cite a report in `docs/deep-research/`.

Everything below is derived from `docs/features-to-triage/APPS-00-product-brief.md`, the six mocks in `design/mocks/html/`, and the specs of the items that have been built. Nothing here is a market claim; see **Market context** for why there are none.

## What it is

Deep research control plane for macOS, iPhone, iPad and the web.

Dossier already ships an engine: `dossier-research-mcp`, an MCP server that runs
multi-backend deep research as durable 4–60 minute background jobs, verifies the
citations it returns, and refuses to spend past a budget. This is the layer above
it. Your provider keys and a separate budget per key live in one place; your own
Macs execute the job; a report lands at a URL you can share; and the same thing runs
in our cloud if you would rather not run it yourself.

## Who it's for

Someone who already runs deep research through an agent or a CLI, holds their own
provider API keys, and has at least one Mac that can stay awake for an hour.

The moment they reach for it is the one after they start a run. A 4–60 minute job is
not something you watch. Today that means a terminal window you cannot close, on one
machine, in one room. Dossier is for the part after you walk away: the run keeps
going on the Mac, the phone tells you when it needs an answer, and the report is
waiting at a URL.

There is a second reader the product deliberately serves: someone with no keys at
all. `design/DESIGN.md` §7 puts it plainly — *a stranger with no key is the common
case* — so every provider row carries a link out to that provider's signup page,
and prepaid credits exist for people who never want to hold a key.

## The problem

Nobody has published research on this and this document does not pretend otherwise
(see **Market context**). What follows is the problem as `APPS-00` states it and as
the mocks were built to answer, not as a measured market finding.

A deep research run is long, expensive and driven from a CLI on one machine. Four
things follow from that, and each is a screen in the mocks:

- **Keys scatter.** Every tool wants its own copy of the same four or five provider
  keys, and no tool can tell you what any of them has cost you.
- **Spend is invisible until the bill.** A run's cost is a band, not a number, and
  there is usually no cap between "start" and "invoice".
- **The run is stranded on one machine.** You cannot check it, answer its clarifying
  question, or read its output from anywhere else.
- **Failure is quiet.** The sibling project `claude-lifeline` measured this exact
  class of work: across its own workflow runs, most had quietly lost at least one
  agent, and of the agents that died almost every cause was temporary. A long job
  driven through a CLI reports "completed" having lost work, and nothing says so.

## How Dossier answers it

The Mac is the keyholder and the executor; everything else asks it for something.
Keys, per-key budgets and runner choice live there, and a budget that would be
exceeded blocks the run before any money moves rather than after.

Every other surface is a view onto that. A phone pairs with a code, picks whichever
Mac is awake and keyed, and dispatches; the run's clarifying questions arrive as
push notifications and its progress sits in a Live Activity. The web app does the
same job for people who would rather not own the machine, executing in a sandbox
against keys they supply.

Recovery is treated as a feature rather than an error path, because the failure
above is the normal case: temporary failures retry with backoff, a usage cap parks
the run until capacity frees, and going offline pauses rather than fails.

And the money is legible. Every transaction carries the AI-generated title and
one-line summary of the run that incurred it, so a spend list reads as what you
bought rather than as a column of debits.

## Surfaces

Kept in sync with `docs/ARCHITECTURE.md`.

| Surface | What it is for |
|---|---|
| **macOS** (`apps/macos`) | The keyholder and executor. Menu bar and window as co-equal surfaces; holds keys, budgets and runner choice, accepts jobs from paired phones, hosts the app MCP server. |
| **iOS / iPadOS** (`apps/ios`) | Dispatch and read. Pair by code, pick a Mac or the cloud, answer clarifying questions by push, read and export the report. iPad gets its own three-column layout, not a stretched phone. |
| **Web** (`apps/web`) | The same control plane in a browser, executed in a sandbox for subscribers, plus the public report URLs every other client links out to. |
| **API** (`apps/api`) | Pairing, device registry, dispatch, settings sync, budgets, ledger, credits, billing webhooks. |
| **Admin** (`apps/admin`) | Allowlisted support and abuse console. A separate trust domain. Not built. |
| **`dossier-app-mcp`** (`packages/app-mcp`) | A second MCP server exposing *app* actions rather than research primitives, so an agent can drive the product. Takes a configurable cloud URL, so it can point at our cloud, a self-hosted deployment, or localhost. |
| **`dossier-research-mcp`** (`packages/mcp`) | The published engine. Its own npm package, its own release workflow, and out of scope for the client work. |

## Market context *(research)*

**There is none, and that is a deliberate state rather than an oversight.**
`docs/deep-research/README.md` records it: the client apps were specified from the
owner's context and the existing engine, not from commissioned research. The
directory is empty.

So this document names no competitor, quotes no competitor's price, and claims no
gap in a market it has not measured. A comparative table assembled from memory would
be the most damaging thing this file could carry, because `docs/MARKETING-FEATURES.md`
and the marketing site are both instructed to ground themselves in this section.

What research would have to establish before any comparative claim ships:

1. **What the alternatives actually are.** Hosted deep-research products, agent
   harnesses people already own, and doing it by hand are three different
   competitors and probably three different buyers.
2. **What they charge, and for what unit** — per seat, per run, per token — because
   Dossier's own pricing is set to cover sandbox cost rather than to profit, and
   that only reads as a position against a measured comparison.
3. **Whether bring-your-own-keys is a preference or a constraint.** The whole free
   tier rests on the assumption that people would rather run it on hardware they
   own. It is an assumption.
4. **What a buyer thinks a research report is worth**, which sets whether prepaid
   credits are a convenience or the actual product.

Run it with the engine in this repo and export the report to `docs/deep-research/`;
then this section gets rewritten with citations and the *(research)* marker starts
meaning something.

## Positioning in one line

> A control plane for deep research across macOS, iPhone, iPad and the web: your
> provider keys and a separate budget per key in one place, your own Macs doing the
> work, and a report at a shareable URL when it lands. Free on your own machines; a
> subscription buys cloud execution and nothing else.

`README.md` already leads with **"Research your AI can be held to"**, which is the
engine's claim: citations are dereferenced, support is counted in independent
domains rather than in how many models agreed, and costs are stated as estimate
bands rather than quotes. The line above is the apps' claim and sits under it. There
is not a third one.

## Status

Nothing has shipped to a user. Every client capability described above is built and
gated on a local integration branch that has not been pushed, has no App Store
submission behind it, and has no deployed web URL — `dossier.fledgeling.app` and
`app.dossier.fledgeling.app` do not resolve. `docs/LAUNCH.md` owns that, and
`docs/MARKETING-FEATURES.md` marks what is built versus what is released.
