# Dossier — Marketing features

> Keep this current (CLAUDE.md rule): when a feature ships or changes, update its row in the same change. This file feeds the marketing site, release notes, and App Store copy — a stale row becomes a false public claim.

Each row pairs the feature with its benefit in the reader's terms and the proof (shipped behaviour, never aspiration). Pricing-relevant rows note their tier.

**Read this before quoting any row.** *Built* is not *released*. Everything marked
Built exists as gated code on a local integration branch that has not been pushed,
has no App Store submission behind it, and has no deployed web address — neither
`dossier.fledgeling.app` nor `app.dossier.fledgeling.app` resolves. No row below
describes something a member of the public can use today. `docs/LAUNCH.md` owns the
gap between the two states.

Status vocabulary: **Built** (exists, gated, matches its mock) · **Partial** (one
surface has it, another deliberately deferred) · **Not built**.
Tiers: **Free** (your own Macs, your own keys, or your own endpoint) · **Cloud**
(subscription) · **Subscribers** (cloud subscribers only) · **All**.

| Feature | Benefit (reader's terms) | Proof / mechanics | Tier | Status |
|---|---|---|---|---|
| Provider keys in one place | Set each key once instead of pasting the same five keys into five tools | Per-provider rows on macOS and the web; the key is never rendered in full (last four characters, the rest a fixed bullet run); every provider row links out to that provider's signup page, because a stranger with no key is the common case | All | Built |
| A budget per key | Four provider keys means four independent caps, not one global cap you have to reason about | Each key carries its own limit, period and spend. Cents are integers; a run is charged at the high end of its estimate band, so a cap cannot be walked past by rounding | All | Built |
| Refused before spend, not after | You find out you are over budget before the money moves | A run that would breach its key's budget is blocked at dispatch, and the reason is returned through the app MCP server's tool result as well as the UI, so an agent driving the product cannot see an opaque failure | All | Built |
| Warned on approach, not only on breach | The email arrives while you can still do something about it | Threshold notices over two channels, email and push, latched so a threshold notifies once rather than on every tick | All | Built |
| Your own Macs execute the run | The hardware is one you already own, and it stays free | Runner abstraction over the Claude, Codex and Cursor CLIs, the Vercel AI SDK and the eve harness. A runner's identity is checked before execution: an unidentified binary is ambiguous and is never run. An unavailable runner stays visible and disabled with the reason stated, because the reason is the actionable part | Free | Built |
| The research skill, installed for you | Whichever runner you pick already has `/dossier-report` | Installs the skill into the Claude, Codex and Cursor configuration locations | Free | Built |
| Pair a phone to your Macs | Dispatch from the phone in your pocket to the Mac in the other room | QR code or a short code that is read aloud across a room, with an explicit countdown to expiry, rate limiting, and single use. Pairing over the LAN needs no account | Free | Built |
| A fleet you can read | You can see which machine can actually take work before you send it one | Machine name, renameable in place, a state dot, and whether it is reachable and keyed. An unreachable machine is dimmed, never hidden: a fleet that silently drops a machine is how a user concludes the product is broken | Free | Built |
| A run in flight, stated honestly | You are told elapsed time and a cost band rather than a percentage nobody can compute | Pulsing dot and a mono elapsed counter, no progress bar. Cost is always an estimate band, never a quote | All | Built |
| Recovery instead of a false "completed" | A dropped connection or a usage cap costs you minutes, not the run | Temporary failures retry with backoff, a usage cap parks the run until capacity frees, going offline pauses rather than fails, and a run only settles once | All | Built |
| Reports at a shareable URL | Send someone the research instead of a file | Published at `/r/<slug>`, with the source and distilled markdown downloadable from the page. Withdrawn, expired and never-published are each named on the page rather than collapsed into one 404 | All | Built |
| Take the report with you | The whole artifact, not a copy-paste of the prose | A bundle of the HTML report, the source markdown, the distilled markdown and the source registry, into Files or by email. The emailed zip goes only to the authenticated user's own address | All | Built |
| A ledger that says what you bought | A spend list you can read a month later | Every transaction carries the run's AI-generated title and one-line summary. The label exists at the moment the money is committed, so a charge cannot be unlabelled. A cancelled run keeps its committed cost rather than disappearing | All | Built |
| Live Activities and widgets | The status lives where you already look, so you can stop watching | Lock Screen Live Activity and the three Dynamic Island presentations; Home Screen, Lock Screen and StandBy widgets; a Control Centre control that starts a run; the Mac's Notification Centre and Desktop widgets, with the menu bar icon as the Mac's own Live Activity. The Live Activity ends when the run settles, including on failure, stall and budget refusal | All | Partial — the widget and Live Activity targets are built on both platforms; the iOS app's own screens are not (`DOS-ios-shell`) |
| Cloud sync, off by default | Nothing leaves the machine until you say so, and you are told exactly what will | The toggle is preceded by a sheet that itemises what uploads rather than summarising it, because the implementation generates the list and the upload from one table and a summary cannot be checked against a payload. Keys are sealed with AES-GCM before they leave | All | Built |
| Cloud execution | You do not have to own or wake a Mac | Runs execute server-side against keys you supply. One entitlement reconciles the two tills: subscribe on iOS and you are entitled on the web, and the same entitlement is never sold twice | Cloud | Partial — web is built; the iOS paywall view is deferred to `DOS-ios-shell` |
| Prepaid credits | Run without holding a provider key at all | A balance that spends against our provider accounts when no key of yours covers the run. Top-ups of $25, $50 and $100. A non-subscriber is shown the reason credits are unavailable, with no balance and no top-up button, because a `$0.00` balance you cannot add to is a disabled control wearing a different hat | Subscribers | Built |
| Drive it from an agent | An agent can run the product, not just the research engine | `dossier-app-mcp` — create a run, get back the report URL and each markdown file individually, plus any errors and any budget issue. Takes a configurable cloud URL, so it points at our cloud, your self-hosted deployment, or localhost | All | Built, not published to npm |
| Claim what you ran anonymously | An account is an upgrade, not a precondition | Reports are stored against a device id with no account required, and can be claimed by an account later | All | Built |

## Not built, and stated here so a row above is not read as covering it

- **The iOS app's screens.** `apps/ios` carries the widget and Live Activity
  targets and the shared model; the tabs, fleet, composer, reader and paywall are
  `DOS-ios-shell`, which has not started. Three merged items deferred their phone
  view to it for the same reason.
- **The admin console.** A separate trust domain, and it needs paying users before
  it is worth building.
- **The three typefaces.** `design/DESIGN.md` §10 says bundle Bricolage Grotesque,
  Space Mono and Newsreader in the app targets. The repo contains no font file, so
  a native surface currently renders in the system face. `DOS-typefaces`.
- **A marketing landing page.** `apps/web/app/page.tsx` is still the scaffold
  placeholder. No brief ever claimed `/`.

## Pricing

Not a recommendation. The commercial model is decided in `docs/features-to-triage/APPS-00-product-brief.md`
and implemented by `DOS-auth-billing`; the amounts below are the ones the mocks draw
and the shipped catalogue carries, and they are exact amounts rather than bands
because a subscription price is a fact.

| Path | Cost |
|---|---|
| Pair to your own Mac(s), with your own keys | **Free, for ever** |
| Point the apps at your own hosted Dossier endpoint | **Free** |
| Cloud execution from the web | Stripe subscription |
| Cloud execution from iOS / iPadOS | App Store subscription (StoreKit 2) |
| Prepaid AI credits | Cloud subscribers only |

| Plan | Web (Stripe) | App Store (StoreKit) |
|---|---|---|
| Monthly | `$12.00` | `$13.80` |
| Quarterly | `$33.00` | `$37.90` |
| Annual | `$120.00` | `$138.00` |

**The App Store prices carry roughly +15% to absorb Apple's cut**, and both prices
are disclosed on both surfaces: the web pricing card names the App Store price and
the iOS card names the web one. Hiding the cheaper price from the buyer looking at
the dearer one is the thing that rule exists to prevent.

The subscription is priced to cover sandbox cost rather than to profit, and it buys
**whose machine runs the job** — not the product. A lapsed subscription degrades to
free and your own Macs keep working; that is enforced by the dispatch guard, which
takes no entitlement input at all when the target is a Mac.

**Credits are gated to cloud subscribers** because credits exist only where we are
fronting provider spend, which is only in the cloud. A free user running on their own
Mac with their own keys has no credit balance and no way to add one.

**One flag carried forward, not silently fixed.** The App Store quarterly is
`$37.90`, which is an uplift of 14.85% rather than 15.00% — `$37.95` would be exact.
`$37.90` is what the mock draws and what shipped; the shipped catalogue records the
real uplift per plan rather than computing it from a constant, and the test asserts a
14–16% band because App Store price points are a rounded ladder. If `$37.90` was a
typo, the mock and the catalogue change together. Raised by `spec-DOS-auth-billing`
§9 and repeated here because this is the file a price gets copied out of.
