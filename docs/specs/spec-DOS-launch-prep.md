# spec-DOS-launch-prep — fill the scaffolded launch docs

**Brief:** [`docs/features-to-triage/DOS-launch-prep.md`](../features-to-triage/DOS-launch-prep.md)
**Surface:** docs (no product code)
**Status:** In review
**Branch:** `feature/DOS-launch-prep`

---

## 1. What this item actually is

Four files exist as slipway scaffolds. A scaffold with headings, a table header and
angle-bracket placeholders reads as a filled document to anyone skimming a repo,
which is worse than an absent one: an absent doc is a known gap, a template is a
false positive. The brief's acceptance is binary per file — **real content or
deleted**.

| File | Its job, if it has one | Verdict |
|---|---|---|
| `OVERVIEW.md` | Positioning source of truth; grounds `MARKETING-FEATURES.md`, the briefs and the marketing site | **Fill** |
| `docs/MARKETING-FEATURES.md` | The feature set as a buyer sees it, with the tier each sits in | **Fill** |
| `docs/LAUNCH.md` | The launch mile: domain, legal, App Store kit, analytics, mechanics | **Fill** |
| `SETUP-NEXT-STEPS.md` | The one-time manual steps, and which are still open | **Fill** |

**None is deleted.** Each has a distinct job that nothing else in the repo does.
`docs/ARCHITECTURE.md` maps surfaces and boundary rules; `docs/DEPLOYMENT.md` holds
durable deploy knowledge and explicitly delegates one-time setup to
`SETUP-NEXT-STEPS.md`; `ORCHESTRATOR.md` is the fleet's memory, not a buyer-facing
or an operator-facing document. Deleting any of the four would lose the only copy
of something.

## 2. The rule every one of them is written under

**Nothing in these documents is invented.** Every claim traces to one of:

- `APPS-00-product-brief.md` — the commercial model, the surfaces, the wedge
- `design/DESIGN.md` §9 — voice: plain, precise, a little dry; costs and
  uncertainty stated early; no apology theatre
- the six mocks in `design/mocks/html/` — authoritative on behaviour, and the
  only authority on prices and on which screens exist
- `docs/specs/spec-DOS-*.md` — what each merged item actually built
- the repo and the machine, measured (DNS, `/etc/hosts`, `.vercel/`, git remote)

Where a fact does not exist, the document says so in place of the fact. Two rules
inherited rather than chosen:

- **CP §5:** no hard-coded volatile metrics in prose docs — no test counts, no LOC,
  no coverage percentages. They go stale on the next merge and then read as lies.
- **DESIGN.md §9:** say whether a constraint was *enforced* or merely *requested*.
  Applied here to launch state: a step that was run and a step that merely appears
  in a checklist are different facts and are never rendered the same way.

## 3. The open question, resolved

The brief carries one: the apps assume `app.dossier.fledgeling.app`, and
`dossier.fledgeling.app` did not resolve on 8 August 2026.

### 3.1 What was measured, on 9 August 2026

| Host | A / CNAME | Read as |
|---|---|---|
| `fledgeling.app` | `A 216.150.1.1` | registered, live, on Vercel |
| `www.fledgeling.app` | `CNAME 1f91e36e6e84f52f.vercel-dns-016.com` | on Vercel |
| `dossier.fledgeling.app` | *(none)* | **does not resolve** |
| `app.dossier.fledgeling.app` | *(none)* | **does not resolve** |

`fledgeling.app`'s nameservers are `dns1.registrar-servers.com` /
`dns2.registrar-servers.com` — Namecheap BasicDNS. The parent domain is **owned
and already serving from Vercel**; the two subdomains simply have no records.
Checked against the system resolver and against `8.8.8.8`, so this is absence of a
record rather than a stale local cache.

### 3.2 Therefore the subdomain plan is CONFIRMED as feasible, and the act is OPEN

This is not an unresolved product question. It is a two-step owner action on a
domain that is already held, and the mechanism is already in use for roughly a
dozen sibling subdomains on the same zone:

1. an `A` record for the host at Namecheap (merge, never replace — the zone holds
   live records for other subdomains), and
2. `vercel domains add <host>` against the app's own Vercel project.

The design contract already decided which host does what, and the mocks draw both
verbatim: the app is `app.dossier.fledgeling.app` (`/login`, `/spend`, `/devices`,
`/devices/pair`) and published reports are `dossier.fledgeling.app/r/<slug>`. The
mocks are authoritative on behaviour, so this spec does not re-open it.

The code already treats it as an env change rather than a code change —
`reportPublicUrl()` reads `REPORT_PUBLIC_BASE_URL` falling back to
`NEXT_PUBLIC_APP_URL`, both documented in `apps/web/.env.example` as waiting on
this item. Nothing has to be rebuilt when the records land.

### 3.3 What stays genuinely unresolved, and is recorded as such

- **The records do not exist and only the owner can create them.** Until they do,
  no launch copy carries either host. `docs/LAUNCH.md` states the hosts as *the
  plan*, marked unresolved, and every checklist item that would publish a URL is
  blocked on it explicitly.
- **`app.dossier.` is a two-label host under a zone whose other subdomains are all
  single-label.** Namecheap accepts the host `app.dossier` and Vercel issues a
  certificate for any domain explicitly added, so it works — but a future move of
  the zone to a wildcard (`*.fledgeling.app`) would **not** cover it, because a
  wildcard matches exactly one label. Recorded so the wildcard is not adopted
  later without noticing what it breaks.
- **An exact-match domain is not a cheap alternative.** `dossier.app`,
  `dossier.com`, `dossier.dev` and `dossier.io` all return nameservers, so all four
  are registered by third parties; `dossier.io` sits on Afternic, i.e. an
  aftermarket listing rather than a registration. The `.app` subdomain plan is not
  a compromise pending a better domain — it is the plan.
- **The Namecheap MCP could not be reached from this machine** (`error 1011150:
  Invalid request IP` — the calling IP is not on the account's API allowlist), so
  the zone was not read through it and no availability call was made through it.
  Registration status above is from public nameserver lookups instead, which
  answers "is it taken" without needing the account.

## 4. Per-document acceptance

### 4.1 `OVERVIEW.md`

Fills every placeholder from `APPS-00` and the mocks. Two decisions:

- **The `*(research)* Market context` section is not fabricated.**
  `docs/deep-research/README.md` says the corpus is *empty by design* — the client
  apps were specified from the owner's context, not from commissioned research. A
  competitor table with prices nobody measured would be the single most damaging
  thing this document could carry, because `MARKETING-FEATURES.md` and the
  marketing site are both told to ground themselves in it. The section therefore
  states the gap and names what research would have to establish before any
  comparative claim ships.
- **The positioning line is derived, not invented.** `README.md` already leads with
  *"Research your AI can be held to"* and `APPS-00` opens with the control-plane
  sentence; the one-liner reconciles those rather than proposing a third.

### 4.2 `docs/MARKETING-FEATURES.md`

- One row per shipped capability, each traced to the merged item that built it.
- **Status is honest about the difference between built and released.** Every row
  is built and gated on a local integration branch that has never been pushed and
  has no App Store or Vercel deployment behind it. The file uses one status
  vocabulary — *Built* / *Partial* / *Not built* — and a header line stating that
  nothing has shipped to a user, so no row can be read as a public claim.
- **Prices reconcile to `DOS-auth-billing` exactly**, which took them from the
  mocks: web `$12.00` / `$33.00` / `$120.00`, App Store `$13.80` / `$37.90` /
  `$138.00`. The quarterly uplift is 14.85%, not 15% — carried forward as the
  spec's own flag rather than silently corrected, because the mock is authoritative
  and this file is not the place to change one.
- No test counts, no coverage numbers (CP §5).

### 4.3 `docs/LAUNCH.md`

- **Domain** — §3 above, stated as plan + evidence + the blocked act.
- **Legal** — `/privacy` and `/terms` exist and both carry an explicit *Draft — not
  yet reviewed* line in the rendered page. Owner review is required before
  publication and before any App Store submission, which needs a live policy URL,
  which is blocked on the domain.
- **App Store kit** — a shot list mapped to **named frames in the existing mocks**,
  per surface, in the order a store listing reads. Privacy-data inventory drawn
  from what the code actually collects. Review notes naming how a reviewer reaches
  a feature that requires a paired Mac.
- **Analytics** — the scaffold's event table is kept but corrected against reality:
  `@vercel/analytics` is installed and `<Analytics />` is in the root layout, so
  pageviews are wired; **no custom event is emitted anywhere in the codebase**, so
  every row in that table is a specification, not a description. Marked as such.
  The `motion_variant` row belongs to a marketing page that is not in this repo.
- **Launch mechanics** — the scaffold offers `waitlist+referral | trial | direct
  sale | App Store` and asserts "the `waitlist` module ships it". There is no
  waitlist module in this repo. Recorded, not papered over.

### 4.4 `SETUP-NEXT-STEPS.md`

Rewritten as two lists — **run** and **open** — with the evidence for each verdict
named inline, because "we think this was done" is the state this document exists to
prevent. Also corrects three factual errors the scaffold carries:

1. Every path points at the slipway scratchpad
   (`/private/tmp/claude-501/.../scaffold/dossier`). The repo is at
   `~/Dev/deep-research-mcp`. Every command in the file is currently uncopyable.
2. It says the remote is `git@github.com:fledgeling-co/dossier.git` and tells the
   reader to create it. The real remote is
   `git@github.com:fledgeling-co/dossier-research-mcp.git` and it exists — but
   only `main` is pushed, and every app on this fleet lives on an unpushed local
   branch.
3. It ends by telling the reader to bootstrap `DESIGN.md` and add the project to
   `ARMADA.md`. `DESIGN.md` was bootstrapped and is now the binding design
   contract; the `ARMADA.md` entry exists but says *"apps design contract complete,
   no implementation started"*, which four merged waves have made false.

## 5. Deliberately out of scope

- **Fixing anything the audit found.** `apps/web/app/page.tsx` is still the slipway
  placeholder ("Scaffolded and ready. Next: SETUP-NEXT-STEPS.md"), no brief ever
  claimed `/`, and a launch has nothing to point at. Recorded in `LAUNCH.md` as a
  blocker; not fixed here — this is a P2 docs item and `/` is a design surface.
- **`README.md`.** Its status line says *"design contract complete, implementation
  not started"*, which is stale. It is `DOS-brand-assets`' surface and that runner
  is live in a sibling worktree; editing it here is the shared-surface clobber
  `ORCHESTRATOR.md` warns about. Reported instead.
- **Buying, pointing or verifying a domain**, creating any account, or publishing
  anything. Owner actions by the launch doc's own first line.
- **The `ARMADA.md` refresh.** Portfolio surface, outside this repo, and it wants
  the whole fleet's merged state rather than this branch's.
- **Writing final App Store listing copy.** The kit specifies the constraints, the
  grounding and the shot list; the store's own name/subtitle strings are voice work
  and are routed to `create-luke-content` before submission.

## 6. What was verified, and what was not

**Verified** — see the branch's report for command output.

- `pnpm gate --force` at the repo root, uncached.
- Every internal link in the four documents resolves to a real path in this tree.
- Every host claim re-measured with `dig` against two resolvers.
- Every "run"/"open" verdict in `SETUP-NEXT-STEPS.md` is backed by a filesystem or
  DNS check named beside it, not by inference.

**Not verified.**

1. **That the DNS plan works end to end**, because the records do not exist and
   creating them is an owner action. What is verified is that the parent zone is
   held and already serving from Vercel by exactly this mechanism.
2. **The Namecheap zone's current contents.** The API refused this machine's IP.
   The count of sibling subdomains is from prior project knowledge, not read live,
   and is stated as approximate wherever it appears.
3. **Anything about a real App Store submission.** No build has been submitted; the
   privacy-data inventory is derived from reading the code, not from a completed
   App Store Connect questionnaire.
