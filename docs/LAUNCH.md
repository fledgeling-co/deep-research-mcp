# Dossier — Launch operations

The launch mile stays human-owned; this file makes it small and well-informed. Agents fill sections and print commands; the owner runs anything that creates an account, spends money, or publishes.

Filled by `DOS-launch-prep`, 9 August 2026. Every host claim below was measured on
that date, not assumed.

---

## Domain

### The plan

| Host | Serves | Set by |
|---|---|---|
| `app.dossier.fledgeling.app` | The web app: `/login`, `/devices`, `/devices/pair`, `/budgets`, `/runs`, `/pricing`, `/claim` | `NEXT_PUBLIC_APP_URL` |
| `dossier.fledgeling.app` | The public report pages, `/r/<slug>`, and the marketing site | `REPORT_PUBLIC_BASE_URL` |

This split is not a proposal. The mocks draw both hosts verbatim — the web mock's
chrome reads `app.dossier.fledgeling.app/spend` and its published-report frame reads
`dossier.fledgeling.app/r/8fe3a686` — and the mocks are authoritative on behaviour.
The macOS app already defaults its endpoint to the first, and
`packages/app-mcp` names it in the error it prints when no origin is configured.

**Neither of them is a code change.** `reportPublicUrl()` reads
`REPORT_PUBLIC_BASE_URL`, falling back to `NEXT_PUBLIC_APP_URL`; both are documented
in `apps/web/.env.example` as waiting on this item. When the records exist, this is
an environment edit.

### What was measured, 9 August 2026

```
fledgeling.app              A     216.150.1.1
www.fledgeling.app          CNAME 1f91e36e6e84f52f.vercel-dns-016.com.
dossier.fledgeling.app      (no answer)
app.dossier.fledgeling.app  (no answer)
fledgeling.app              NS    dns1.registrar-servers.com. dns2.registrar-servers.com.
```

Checked against the system resolver and against `8.8.8.8`, so the two empty answers
are an absent record rather than a stale cache.

Read: **the parent domain is registered, on Namecheap BasicDNS, and already serving
from Vercel.** The two subdomains simply have no records yet. The zone already
carries roughly a dozen sibling subdomains pointed at Vercel the same way, so the
mechanism is proven on this exact domain.

### Owner action — two steps per host

1. **DNS at Namecheap.** Add an `A` record per host. Use a **merge**, never a
   replace: the Namecheap API's zone write is replace-all, and the zone holds live
   records for other subdomains that a replace would delete.
2. **Attach at Vercel.** `vercel domains add <host> <project>` against the `apps/web`
   project, then confirm the certificate issues.

Then set `NEXT_PUBLIC_APP_URL` and `REPORT_PUBLIC_BASE_URL` in Vercel's project
environment, and mirror the hosts into the local Caddy/hosts setup if a
production-shaped local origin is wanted.

### Caveats, recorded rather than discovered later

- **`app.dossier` is a two-label host** under a zone whose other subdomains are all
  single-label. Namecheap accepts it and Vercel will issue a certificate for any
  domain explicitly added, so it works. But a wildcard — `*.fledgeling.app` — would
  **not** cover it, because a wildcard matches exactly one label. If the zone ever
  moves to Vercel nameservers with a wildcard, this host breaks and the report host
  does not.
- **An exact-match domain is not a cheap fallback.** `dossier.app`, `dossier.com`,
  `dossier.dev` and `dossier.io` all return nameservers, so all four are registered
  by third parties; `dossier.io`'s sit with Afternic, which is an aftermarket
  listing rather than a live site. The subdomain plan is the plan, not a holding
  position.
- **The Namecheap API refused this machine** (`error 1011150: Invalid request IP`),
  so the zone was not read live and no availability call went through it. The
  registration statuses above come from public nameserver lookups, which answer "is
  it taken" without needing the account. The sibling-subdomain count is from prior
  project knowledge and is approximate.

### Until the records exist

**No launch copy carries either host.** Every item in this file that would publish
one is marked blocked on this section. `docs/MARKETING-FEATURES.md` says the same in
its header. This is the whole reason the domain section comes first.

- [ ] `dossier.fledgeling.app` — DNS created, attached at Vercel, certificate issued
- [ ] `app.dossier.fledgeling.app` — same
- [ ] `NEXT_PUBLIC_APP_URL` and `REPORT_PUBLIC_BASE_URL` set in the Vercel project

## Legal

Both pages exist and both render an explicit *Draft — not yet reviewed* line, so a
visitor cannot mistake either for a reviewed policy.

- [ ] **Privacy policy** — `apps/web/app/privacy/page.tsx`, published at `/privacy`.
      Owner review REQUIRED before launch and before any App Store submission.
      Three placeholders in it are load-bearing and must be resolved by a human:
      the contact address is literally *"replace with a monitored address before
      launch"*, the processor list is offered "on request" rather than enumerated,
      and it points at "the usage analytics events listed in our launch
      documentation" — which is the table below, and that table is a specification
      rather than a description (see **Analytics**). A privacy policy that describes
      collection which does not happen is as wrong as one that omits collection
      which does.
- [ ] **Terms** — `apps/web/app/terms/page.tsx`, published at `/terms`. Owner review
      before publication.
- [ ] Both need a resolving URL before Apple will accept a submission. **Blocked on
      Domain.**

## App Store kit *(native surfaces only)*

Two submissions share this kit: the Mac App Store build of `apps/macos` and the iOS
/ iPadOS build of `apps/ios`.

### Name and subtitle

Apple caps both at 30 characters. Three candidates, drafted in Luke's voice and
grounded in `OVERVIEW.md`:

| # | Name | Subtitle |
|---|---|---|
| A | `Dossier` (7) | `Run deep research on your Mac` (29) |
| B | `Dossier: Deep Research` (22) | `Your keys, budgets and Macs` (27) |
| C | `Dossier Research` (16) | `Deep research you can check` (27) |

A is the recommendation: the verb names the outcome, which `design/DESIGN.md` §9
asks for, and it states the wedge — the machine is yours. B carries the category in
the name, which helps search and costs the subtitle its verb. C leans on the
engine's existing brand line, *"Research your AI can be held to"*, and is the right
choice only if the store listing is going to lead on verification rather than on
control.

Confirm the character limits in App Store Connect at submission; Apple has changed
them before. The promotional text, description and keywords are a
`create-luke-content` task grounded in `OVERVIEW.md` and `docs/MARKETING-FEATURES.md`,
and are not drafted here because they are the copy most likely to age between now
and a submission that is still blocked on a domain.

### Screenshot shot-list

**These are captures of the running app, not the mocks.** Apple requires screenshots
of the actual software. The mock frame named in each row is the *reference* the
capture must match, and every frame named below exists — the file and the frame's own
heading are given so the capture can be checked against it rather than eyeballed.

Order matters: a store listing is read left to right and most people see the first
two. Each list therefore opens on the thing the product is for, not on a settings
screen.

**iOS — `design/mocks/html/dossier-ios-mock.html`**

| # | Shot | Reference frame | Why it earns the slot |
|---|---|---|---|
| 1 | Run in flight, with the Live Activity visible | *Run in flight + Live Activity* | The product in one image: a long job you have stopped watching |
| 2 | Fleet | *Fleet* | Names the wedge — your own Macs, one of them asleep and dimmed rather than hidden |
| 3 | New research, showing the cost band | *New research* | Cost stated before spend, as a band |
| 4 | Report reader | *Report reader + export* | What you actually get |
| 5 | Clarifying question arriving as a push | *Push notifications* / *Clarifying questions* | The interaction nobody expects and everybody likes |
| 6 | Spend | *Spend* | The ledger row that says what it bought |
| 7 | Pairing | *Pairing* | Answers "how does the phone reach my Mac" before the reviewer asks |
| 8 | Subscription | *Subscription* | Required in practice: the paywall must be visible in the listing |

**iPadOS — `design/mocks/html/dossier-ipados-mock.html`**

| # | Shot | Reference frame |
|---|---|---|
| 1 | Landscape, report with the inspector open | *Landscape — report with inspector* |
| 2 | Landscape, run in flight | *Landscape — run in flight* |
| 3 | Landscape list surface, inspector correctly absent | *Landscape — a list surface has no inspector* |
| 4 | Portrait | *Portrait* |

Shot 3 exists to prove the iPad build is not a stretched phone layout, which
`design/DESIGN.md` §10 names as the failure that section exists to prevent.

**macOS — `design/mocks/html/dossier-macos-mock.html`**

| # | Shot | Reference frame (`<section id>`) |
|---|---|---|
| 1 | Menu bar popover with a run in flight | `#popover` |
| 2 | Main window, run in flight with the dark terminal block | `#running` |
| 3 | Keys and budgets, including a breached budget | `#keys` |
| 4 | Fleet, with rename in place | `#fleet` |
| 5 | Report reader | `#reader` |
| 6 | Ledger | `#ledger` |
| 7 | New research with the runner picker and the cost band | `#new` |
| 8 | Cloud sync disclosure sheet | `#cloudsync` |

**Widgets — `design/mocks/html/dossier-widgets-mock.html`.** Not separate store
slots, but the marketing site and the listing's later shots draw from *Lock Screen —
run in flight*, *Dynamic Island — three presentations*, *Medium — budgets* and *Menu
bar — the Mac's Live Activity*.

Two design rules the captures must not break, because a screenshot is a viewport:
**one proof-red filled moment per shot**, and **a breached budget is never a filled
red bar**. A composite marketing image that puts two red-filled screens side by side
has spent the accent twice.

- [ ] Screenshots captured from real builds at the sizes App Store Connect requires
      for the current device families. **Confirm the required pixel sizes in App
      Store Connect rather than from any list written down in advance — Apple
      revises them with each device generation.**
- [ ] **Blocked on `DOS-ios-shell`** for the iOS and iPadOS sets: the phone app
      currently has widget and Live Activity targets but none of the screens above.
- [ ] **Blocked on `DOS-typefaces`** for every native capture: the three specified
      faces are not bundled, so a native build currently renders in the system face
      and a screenshot taken today would be off-brand and would have to be retaken.

### Privacy-data inventory

For App Store Connect's privacy questionnaire. Read out of the code, not out of
intent — the schemas are `apps/web/lib/models.ts` and the API's own stores.

| Data | Where it lives | Linked to identity | Purpose |
|---|---|---|---|
| Email address | `User.email` | Yes | Sign-in, and the budget and report emails you asked for |
| APNs device token | `User.pushTokens`, `select: false` | Yes | Push for clarifying questions, completion and budget notices |
| Device id, device name, fleet id | `apps/api` device store | Pseudonymous until an account claims it | Pairing, dispatch, and showing which Macs can take work |
| Research question, report title, one-line summary, source list | `Report` | Pseudonymous, or linked once claimed | The reports list, the ledger label, and the published page |
| Report artifacts (HTML, source and distilled markdown) | Vercel Blob, referenced by `Report.artifacts` | As above | The published report and its downloads |
| Subscription record | `Entitlement` — source, the till's own key, plan, period | Yes | Entitling cloud access across both tills |
| Ledger transactions | ledger store | Yes | Balance, usage and the transaction list |
| Provider API keys, **sealed** | Sync envelope, when cloud sync is on | Yes | Carrying settings to your other devices. Sealed on the Mac with a passphrase before upload; the server stores a box it cannot open |
| Page views | Vercel Analytics | No | Traffic |

Three things to state accurately rather than conveniently:

- **Cloud sync is off by default** and the sheet that precedes the toggle itemises
  every field above before anything uploads.
- **Provider keys under cloud sync are end-to-end sealed.** The disclosure sentence
  the product already ships is *"Sealed on this Mac with your sync passphrase before
  they leave it. We store the sealed box and cannot open it."*
- **Cloud execution is a different case and is not built yet.** `APPS-00` specifies
  that running in the cloud means the user's keys are held server-side so a sandbox
  can use them, which is the one place keys leave the machine unsealed, and requires
  that this be stated plainly in the UI. No such storage exists in the code today.
  **When it is built, this table and the privacy policy change in the same commit.**

### Review notes and demo account

App Review has to reach every feature, and this product's default path requires
hardware they do not have.

- [ ] **State the pairing problem in the first line of the review notes.** The free
      path pairs the phone to the reviewer's own Mac, which they will not do. Give
      them a demo account entitled to **cloud**, so every screen is reachable
      without a Mac, and say so explicitly.
- [ ] Provide the demo account's sign-in email and explain that sign-in is a code
      sent by email, not a password — a reviewer given only an email and no password
      field will report the app as broken.
- [ ] Note that a research run takes 4 to 60 minutes and that the reviewer does not
      have to wait: the reports list is seeded, and the run-in-flight state is
      reachable immediately.
- [ ] Name the subscription clearly: it buys cloud execution only, and pairing to
      your own Mac is free for ever. Apple asks what the purchase unlocks.
- [ ] Confirm the account-deletion path App Review requires for an app with accounts
      exists and is reachable from inside the app. **Not currently verified — no
      brief has claimed it.**

## Analytics events

**Current state, measured:** `@vercel/analytics` is a dependency and `<Analytics />`
is mounted in `apps/web/app/layout.tsx`, so page views are collected. **No custom
event is emitted anywhere in this repo.** Every row below is therefore a
*specification for events that do not exist yet*, not a description of collection
that is happening. The privacy policy must not be written as though these are live.

| Event | Where it should fire | Why | Built |
|---|---|---|---|
| `cta_click` | The marketing site's hero and pricing | Top of funnel | No — and the marketing site is a separate repo; `apps/web/app/page.tsx` is still the scaffold placeholder |
| `signup_complete` | `/login`, on successful code verification | Conversion | No |
| `activation` | First run that reaches a published report | The metric that matters. A sign-up that never runs research has not activated | No |
| `paywall_view` / `trial_start` / `paid` | `/pricing` and the billing flow | Monetisation funnel | No — `/pricing` and the Stripe checkout hop exist; neither is instrumented |
| `motion_variant` (property on every event) | The marketing page | The animation on/off A/B. No honest public data exists on it; ours would | No — belongs to the marketing site, not this repo |

One decision to take before implementing any of them: an event carrying a research
question, a report title or a device name would put user content into an analytics
vendor. None of the events above needs to, and none should.

## Launch mechanics

Model: **direct sale plus App Store**, from `docs/MARKETING-FEATURES.md` — a free
tier that is genuinely free for ever, a subscription that buys cloud execution, and
credits for subscribers.

The scaffold offered a waitlist-plus-referral loop and asserted that "the `waitlist`
module ships it". **There is no waitlist module in this repo.** Building one is a
feature with a brief, not a checkbox here.

The order things unblock in, because most of this list is blocked on the first item:

1. - [ ] **Domain** — records created, attached, certificates issued. Everything
        below is downstream of this.
2. - [ ] **Push the branch.** The remote is
        `git@github.com:fledgeling-co/dossier-research-mcp.git` and only `main` is
        on it. Every client app on this fleet lives on an unpushed local
        `ai/monorepo-and-design-contract` and its feature branches. Nothing can
        deploy from a branch that does not exist on the remote.
3. - [ ] **`vercel link`** for `apps/web` — never run in this repo; there is no
        `apps/web/.vercel`. Then set Function CPU to Performance in the dashboard,
        which `vercel.json` cannot express, and confirm the `syd1` region and the
        `/api/health` warm cron took.
4. - [ ] **Something at `/`.** `apps/web/app/page.tsx` is still the slipway
        placeholder reading *"Scaffolded and ready. Next: SETUP-NEXT-STEPS.md"*. No
        brief has ever claimed the landing page, so a launch currently has nothing
        to point at. This is a design surface and needs a mock first.
5. - [ ] **Legal reviewed** and both pages' draft banners removed.
6. - [ ] **Typefaces bundled** (`DOS-typefaces`) before any native screenshot is
        captured.
7. - [ ] **`DOS-ios-shell`** before any iOS or iPadOS submission.
8. - [ ] Analytics events implemented, and the privacy policy reconciled to exactly
        what they collect.
9. - [ ] `armada-sync` run so the portfolio manifest reflects launch state. Its
        current entry says *"apps design contract complete, implementation not
        started"*, which four merged waves have made false.
