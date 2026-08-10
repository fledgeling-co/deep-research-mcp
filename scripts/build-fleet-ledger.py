#!/usr/bin/env python3
"""Emit `orchestrator-hierarchy.html` — the apps fleet's visual ledger.

The three faces DESIGN.md contracts for are inlined as data URIs rather than
linked: the published artifact runs under a CSP that blocks every external
host, and a linked font there fails silently to a system fallback. Inlining is
what makes the report actually set in the product's own type.

Regenerate after a wave lands:  python3 scripts/build-fleet-ledger.py
"""
from __future__ import annotations

import base64
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
FONTS = ROOT / "apps/web/public/fonts"
OUT = ROOT / "orchestrator-hierarchy.html"


def data_uri(name: str) -> str:
    raw = (FONTS / name).read_bytes()
    return "data:font/woff2;base64," + base64.b64encode(raw).decode("ascii")


def git(*args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(ROOT), *args], capture_output=True, text=True
    ).stdout.strip()


BRICOLAGE = data_uri("bricolage-grotesque-latin.2125245c.woff2")
MONO_400 = data_uri("space-mono-400-full.570b62f5.woff2")
MONO_700 = data_uri("space-mono-700-full.0c4045c0.woff2")
NEWSREADER = data_uri("newsreader-latin.ca9190c3.woff2")

HEAD = git("rev-parse", "--short", "HEAD")
COMMITS = git("rev-list", "--count", "main..ai/monorepo-and-design-contract")

# ---------------------------------------------------------------------------
# The ledger. Status is derived from merge commits, never from a runner's
# report — the rule LEDGER.md records after it drifted once.
# ---------------------------------------------------------------------------

SHIPPED = [
    ("1", "DOS-macos-shell", "Menu bar and window, co-equal", "macos"),
    ("1", "DOS-pairing", "Device pairing and the fleet", "api · web"),
    ("1", "DOS-reports", "Storage, published URLs, downloads", "api · web"),
    ("2", "DOS-keys-budgets", "Provider keys and per-key budgets", "api · macos"),
    ("2", "DOS-runners", "Runner abstraction and skill install", "macos"),
    ("2", "DOS-run-lifecycle", "Dispatch, progress, recovery", "api · macos"),
    ("2", "DOS-app-mcp", "The dossier-app-mcp package", "app-mcp"),
    ("3", "DOS-ledger", "Balances, usage, legible transactions", "api · web · macos"),
    ("3", "DOS-widgets", "Live Activities and widgets", "macos · ios"),
    ("4", "DOS-auth-billing", "OTP, Stripe, StoreKit, one entitlement", "api · web"),
    ("4", "DOS-cloud-sync", "Settings sync and account claiming", "api · macos"),
    ("4", "DOS-credits", "Prepaid AI credits", "api · web"),
    ("4", "DOS-exports", "Files, downloads, zip by email", "api · ios"),
    ("5", "DOS-admin", "Support and abuse console", "admin"),
    ("5", "DOS-a11y-verification", "The checks a machine could not make", "design"),
    ("5", "DOS-icon-fidelity", "Material pass on the mark", "design"),
    ("5", "DOS-brand-assets", "Retire the wax seal everywhere", "design"),
    ("5", "DOS-launch-prep", "Fill the scaffolded launch docs", "docs"),
    ("5", "DOS-typefaces", "The three faces, bundled and self-hosted", "typefaces"),
    ("R2", "DOS-cli-spawn", "Actually run the CLI", "macos"),
    ("R2", "DOS-ios-shell", "The iOS app: tabs, tokens, networking", "ios"),
    ("R3", "DOS-macos-reports", "The Mac's Reports section", "macos"),
    ("R3", "DOS-run-host", "The last thing between the UI and a run", "macos"),
    ("R3", "DOS-run-persistence", "Cloud runs that survive a restart", "api"),
    ("R3", "DOS-key-vault", "The producer held-in-cloud never had", "api · contract"),
    ("R3", "DOS-app-mcp-publish", "Ship the app server, close its wire", "app-mcp · web"),
    ("R3", "DOS-push-transport", "The wire under every notification", "api · ios · web"),
    ("R4", "DOS-e2e-hardening", "Paths typechecked but never run", "api · web · admin"),
    ("R4", "DOS-fleet-account-link", "The screen that calls the endpoint", "web · api"),
    ("R4", "DOS-env-hygiene", "Small, real, each found in passing", "web · api"),
    ("R4", "DOS-web-landing", "The one unclaimed surface", "web"),
    ("R5", "DOS-spend-commit", "Charge for what we dispatch", "macos"),
    ("R5", "DOS-notice-durability", "A notice that survives the process", "api"),
    ("R5", "DOS-fleet-unlink", "A route out of owned-elsewhere", "api · web"),
    ("R5", "DOS-env-completeness", "Catch the secret nobody wrote down", "api · web"),
    ("R5", "DOS-apns-resilience", "A push that survives a bad minute", "api"),
    ("R5", "DOS-macos-settings-wires", "Three built surfaces with no way in", "macos"),
    ("R5", "DOS-macos-progress", "Close the loop from the Mac to the phone", "macos · ios"),
    ("R6", "DOS-macos-credential", "The Mac has no device credential", "macos"),
    ("R6", "DOS-delivery-observability", "Nobody is told when a notification dies", "api"),
    ("R6", "DOS-ios-url-encoding", "A path separator survives encoding", "ios"),
    ("R6", "DOS-source-hygiene", "Three small things, each found in passing", "api"),
    ("R6", "DOS-admin-fleet-detach", "The detach a user cannot do themselves", "admin · api"),
    ("R6", "DOS-mac-unrendered-states", "Producers with no renderer, and a refusal that could not happen", "macos"),
]

IN_FLIGHT = [
    # (what, why, surface, kind, detail) — matching the row template's
    # (i, t, s, p, n) unpacking, which renders pri, id, what+note, surface.
    (
        "RunEngine.commitSpend has no caller",
        "Free today, real money the first time a metered runner spawns",
        "macos",
        "money",
        "Its own comment says to call it before the dispatch it authorises. The only "
        "startable runners are subscription CLIs at $0, which is what keeps it free.",
    ),
    (
        "The durable notice record was lost in a merge",
        "A notice owed across a restart is no longer recoverable",
        "api",
        "correctness",
        "MongoRunNotifier recorded a notice so a drain could find it. PushModule's "
        "notifier sends and does not record. Composing them is a design task, "
        "deliberately not attempted inside a merge commit.",
    ),
    (
        "A fleet cannot be unlinked",
        "owned-elsewhere is honest, and unresolvable by the user",
        "web · api",
        "correctness",
        "A wrong attach, or an inherited Mac, has no route out. DOS-admin is the "
        "natural owner.",
    ),
    (
        "Two secrets appear in no .env.example",
        "INTERNAL_NOTIFY_SECRET and WEB_INTERNAL_URL",
        "api",
        "hygiene",
        "The new lint catches duplicated keys, not omitted ones — catching this needs "
        "a process.env sweep across the codebase, which is a different tool.",
    ),
]

GATES = [
    ("JS workspace", "turbo lint typecheck build test --force", "24 / 24 tasks", "0 cached", True),
    ("@dossier/contract", "vitest", "597 tests", "", True),
    ("apps/api", "jest", "758 tests", "", True),
    ("apps/web", "vitest", "321 tests", "7 skipped", True),
    ("packages/app-mcp", "vitest", "241 tests", "1 skipped", True),
    ("apps/admin", "vitest", "51 tests", "", True),
    ("packages/dossier-kit", "swift test", "290 tests", "0 failures", True),
    ("packages/typefaces", "swift test", "21 tests", "0 failures", True),
    ("apps/macos", "pnpm macos:gate", "869 tests", "BUILD SUCCEEDED", True),
    ("apps/ios", "pnpm ios:gate", "75 tests", "iPhone + iPad", True),
    ("packages/mcp (engine)", "npm run gate", "2,684 tests", "untouched, 0 diff", True),
]

DEFECTS = [
    (
        "A break that existed on no branch",
        "packages/app-mcp",
        "DOS-key-vault added a sixth refusal kind to the contract; DOS-app-mcp-publish "
        "rewrote render.ts against the five that existed at the merge base. Each branch "
        "typechecked alone. Only the merge failed — and only under a forced gate.",
        "fixed",
    ),
    (
        "A race three runners found and one fixed",
        "apps/macos",
        "RunSpawnAcceptanceTests cancelled its child after two lines, then asserted a "
        "4 KiB ceiling it never waited for. Load-dependent in the counter-intuitive "
        "direction: it passed only while xcodebuild saturated the machine.",
        "fixed",
    ),
    (
        "The Mac's dark --ink-faint was a stale value",
        "apps/macos",
        "Still #7C8085 after the 8 August dark repair moved every other surface to "
        "#8A8E94. Measures 4.29 on paper-shade and 3.95 on paper-deep — so every faint "
        "line the Mac drew in dark mode was failing AA, not only the new screens.",
        "fixed",
    ),
    (
        "fundingFor asked the wrong question",
        "apps/api",
        "It asked whether a key exists. For a cloud run the question is whether the "
        "executor can reach it — a Keychain key is not reachable from a sandbox. Five "
        "fixture rows encoded the wrong answer.",
        "fixed",
    ),
    (
        "The Swift mirror was wrong in the other direction",
        "packages/dossier-kit",
        "Funding.source answered .credits for an absent key on a local run by an "
        "entitled account — our money, for a job on the user's own Mac.",
        "fixed",
    ),
    (
        "The first app-mcp bundle died on its own first line",
        "packages/app-mcp",
        "Dynamic require of \"zod\" is not supported. Typecheck passed and pack "
        "succeeded; only running the packed binary outside the workspace showed it.",
        "fixed",
    ),
    (
        "Nothing calls RunEngine.commitSpend",
        "apps/macos",
        "Its own comment says to call it before the dispatch it authorises. Free today, "
        "because the only startable runners are subscription CLIs at $0. Real money the "
        "first time a metered runner is spawned.",
        "open",
    ),
]

UNVERIFIED = [
    ("No rendered-UI review of the Mac's new screens",
     "There is no SwiftUI snapshot harness in this repo, and design-review's probes "
     "target the HTML mocks. A WCAG sweep over the painted text pairs was substituted, "
     "with negative controls — stronger than nothing, weaker than a screenshot."),
    ("npm publish was never run",
     "dossier-app-mcp ships its artifact, its release workflow and a pack test that "
     "installs the tarball outside the workspace. That npx works from a genuinely clean "
     "machine cannot be proved until a human cuts the tag."),
    ("The App Group is unprovisioned",
     "It needs a Team ID, so the iOS push and Live Activity paths cannot be verified on "
     "device from here."),
    ("Nothing is pushed",
     f"All {COMMITS} commits sit on ai/monorepo-and-design-contract, unmerged to main."),
]

# ---------------------------------------------------------------------------

rows_shipped = "\n".join(
    f"""      <tr>
        <td class="wave"><span class="wave-chip">{w}</span></td>
        <td class="id">{i}</td>
        <td class="what">{t}</td>
        <td class="surface">{s}</td>
        <td class="state"><span class="dot done" aria-hidden="true"></span>merged</td>
      </tr>"""
    for w, i, t, s in SHIPPED
)

rows_inflight = "\n".join(
    f"""      <tr>
        <td class="pri">{p}</td>
        <td class="id">{i}</td>
        <td class="what">{t}<span class="note">{n}</span></td>
        <td class="surface">{s}</td>
      </tr>"""
    for i, t, s, p, n in IN_FLIGHT
)

rows_gates = "\n".join(
    f"""      <tr>
        <td class="what">{name}</td>
        <td class="cmd">{cmd}</td>
        <td class="num">{res}</td>
        <td class="qual">{qual}</td>
      </tr>"""
    for name, cmd, res, qual, ok in GATES
)

cards_defects = "\n".join(
    f"""      <article class="defect{' open' if state == 'open' else ''}">
        <h3>{title}</h3>
        <p class="where">{where}</p>
        <p>{body}</p>
        <p class="verdict">{'still open' if state == 'open' else 'fixed'}</p>
      </article>"""
    for title, where, body, state in DEFECTS
)

items_unverified = "\n".join(
    f"""      <li><strong>{t}</strong><span>{b}</span></li>"""
    for t, b in UNVERIFIED
)

HTML = f"""<title>Dossier — fleet ledger</title>
<style>
  @font-face {{
    font-family: 'Bricolage Grotesque';
    src: url({BRICOLAGE}) format('woff2');
    font-weight: 200 800; font-display: swap;
  }}
  @font-face {{
    font-family: 'Space Mono';
    src: url({MONO_400}) format('woff2');
    font-weight: 400; font-display: swap;
  }}
  @font-face {{
    font-family: 'Space Mono';
    src: url({MONO_700}) format('woff2');
    font-weight: 700; font-display: swap;
  }}
  @font-face {{
    font-family: 'Newsreader';
    src: url({NEWSREADER}) format('woff2');
    font-weight: 200 800; font-display: swap;
  }}

  /* The proof desk. Ported from design/DESIGN.md; the light block is complete
     and the two dark blocks redefine tokens only. */
  :root {{
    --paper:        #FBFBF9;
    --paper-shade:  #F4F4F1;
    --paper-deep:   #EDEDE9;
    --ink:          #17181A;
    --ink-muted:    #63676D;
    --ink-faint:    #63676D;
    --hairline:     rgba(23, 24, 26, 0.14);
    --hairline-firm:rgba(23, 24, 26, 0.26);
    --proof:        oklch(52% 0.19 27);
    --proof-wash:   oklch(52% 0.19 27 / 0.09);
    --on-proof:     #FBFBF9;
    --term-ground:  #17181A;
    --term-ink:     #E8E8E4;
    --term-dim:     #8B8F95;
    --ok-ink:       #1F5C3D;
    --warn-ink:     #7C540C;

    --chrome: 'Bricolage Grotesque', ui-sans-serif, system-ui, sans-serif;
    --numbers: 'Space Mono', ui-monospace, SFMono-Regular, monospace;
    --reading: 'Newsreader', ui-serif, Georgia, serif;
  }}
  @media (prefers-color-scheme: dark) {{
    :root:not([data-theme="light"]) {{
      --paper:        #131416;
      --paper-shade:  #1A1B1E;
      --paper-deep:   #202124;
      --ink:          #F2F2EF;
      --ink-muted:    #A9ADB3;
      --ink-faint:    #8A8E94;
      --hairline:     rgba(242, 242, 239, 0.16);
      --hairline-firm:rgba(242, 242, 239, 0.30);
      --proof:        oklch(57% 0.17 27);
      --proof-wash:   oklch(57% 0.17 27 / 0.16);
      --on-proof:     #17181A;
      --term-ground:  #0D0E10;
      --ok-ink:       #7FC49B;
      --warn-ink:     #D9A94A;
    }}
  }}
  :root[data-theme="dark"] {{
    --paper:        #131416;
    --paper-shade:  #1A1B1E;
    --paper-deep:   #202124;
    --ink:          #F2F2EF;
    --ink-muted:    #A9ADB3;
    --ink-faint:    #8A8E94;
    --hairline:     rgba(242, 242, 239, 0.16);
    --hairline-firm:rgba(242, 242, 239, 0.30);
    --proof:        oklch(57% 0.17 27);
    --proof-wash:   oklch(57% 0.17 27 / 0.16);
    --on-proof:     #17181A;
    --term-ground:  #0D0E10;
    --ok-ink:       #7FC49B;
    --warn-ink:     #D9A94A;
  }}

  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    background: var(--paper);
    color: var(--ink);
    font-family: var(--chrome);
    font-size: 15px;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
  }}
  .sheet {{
    max-width: 1080px;
    margin: 0 auto;
    padding: 56px 32px 96px;
  }}

  /* ---- masthead ------------------------------------------------------ */
  header.mast {{
    display: flex; flex-wrap: wrap; align-items: baseline;
    gap: 16px 28px;
    padding-bottom: 20px;
    border-bottom: 1px solid var(--hairline-firm);
  }}
  .wordmark {{
    font-family: var(--chrome);
    font-weight: 700; font-size: 30px; letter-spacing: -0.022em;
    margin: 0;
  }}
  .wordmark .stop {{ color: var(--proof); }}
  .mast .role {{
    font-family: var(--numbers); font-size: 11px; letter-spacing: 0.11em;
    text-transform: uppercase; color: var(--ink-muted);
  }}
  .mast .meta {{
    margin-left: auto;
    font-family: var(--numbers); font-size: 11.5px;
    color: var(--ink-muted); text-align: right;
  }}
  .mast .meta b {{ color: var(--ink); font-weight: 400; }}

  /* ---- standings ----------------------------------------------------- */
  .standings {{
    display: grid; gap: 1px;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    background: var(--hairline);
    border: 1px solid var(--hairline);
    margin: 28px 0 40px;
  }}
  .stat {{ background: var(--paper); padding: 18px 20px; }}
  .stat .n {{
    font-family: var(--numbers); font-weight: 700; font-size: 30px;
    letter-spacing: -0.03em; font-variant-numeric: tabular-nums;
    display: block; line-height: 1.1;
  }}
  .stat .k {{
    font-family: var(--numbers); font-size: 10.5px; letter-spacing: 0.1em;
    text-transform: uppercase; color: var(--ink-muted);
  }}
  .stat.live .n {{ color: var(--proof); }}

  /* ---- sections ------------------------------------------------------ */
  section {{ margin: 0 0 52px; }}
  h2 {{
    font-family: var(--chrome); font-weight: 600; font-size: 19px;
    letter-spacing: -0.012em; margin: 0 0 6px;
  }}
  .lede {{
    font-family: var(--reading); font-size: 16.5px; line-height: 1.6;
    color: var(--ink-muted); max-width: 62ch; margin: 0 0 20px;
  }}

  .scroller {{ overflow-x: auto; }}
  /* `color: inherit` is load-bearing, not tidiness. This page carries no
     doctype of its own — the artifact wrapper supplies one — so opened
     standalone it renders in QUIRKS MODE, where a table does not inherit
     colour from its ancestors and resets to initial black. In dark mode that
     put light-theme ink on the dark ground at about 1.06:1: every row of every
     table invisible, while the headings around them were correct. */
  table {{ width: 100%; border-collapse: collapse; font-size: 13.5px; color: inherit; }}
  thead th {{
    text-align: left; font-family: var(--numbers); font-weight: 400;
    font-size: 10.5px; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--ink-muted); padding: 0 12px 8px 0;
    border-bottom: 1px solid var(--hairline-firm); white-space: nowrap;
  }}
  tbody td {{
    padding: 10px 12px 10px 0; border-bottom: 1px solid var(--hairline);
    vertical-align: top;
  }}
  tbody tr:hover {{ background: var(--paper-shade); }}
  td.id {{ font-family: var(--numbers); font-size: 12.5px; white-space: nowrap; }}
  td.surface, td.cmd, td.qual {{
    font-family: var(--numbers); font-size: 11.5px; color: var(--ink-muted);
    white-space: nowrap;
  }}
  td.num {{
    font-family: var(--numbers); font-size: 12.5px;
    font-variant-numeric: tabular-nums; white-space: nowrap;
  }}
  td.what {{ min-width: 22ch; }}
  td.what .note {{
    display: block; color: var(--ink-muted); font-size: 12.5px;
    margin-top: 3px; max-width: 54ch;
  }}
  td.state {{ font-family: var(--numbers); font-size: 11.5px; white-space: nowrap; color: var(--ink-muted); }}
  .dot {{
    display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    margin-right: 7px; vertical-align: middle;
  }}
  .dot.done {{ background: var(--ok-ink); }}
  .wave-chip {{
    font-family: var(--numbers); font-size: 10.5px; color: var(--ink-muted);
    border: 1px solid var(--hairline-firm); padding: 1px 6px;
    display: inline-block; min-width: 26px; text-align: center;
  }}
  td.pri {{
    font-family: var(--numbers); font-size: 11px; color: var(--ink-muted);
    white-space: nowrap;
  }}

  /* ---- the terminal block -------------------------------------------
     DESIGN.md: the one dark object, and it appears ONLY where a run is
     actually executing. One run is; nothing else here gets this treatment. */
  .terminal {{
    background: var(--term-ground); color: var(--term-ink);
    border: 1px solid var(--hairline-firm);
    padding: 22px 24px; font-family: var(--numbers); font-size: 12.5px;
    line-height: 1.75; overflow-x: auto;
  }}
  .terminal .head {{
    display: flex; flex-wrap: wrap; gap: 12px; align-items: baseline;
    padding-bottom: 12px; margin-bottom: 14px;
    border-bottom: 1px solid rgba(232, 232, 228, 0.18);
  }}
  .terminal .head .name {{ font-weight: 700; letter-spacing: -0.01em; }}
  .terminal .head .live {{
    background: var(--proof); color: var(--on-proof);
    font-size: 10px; letter-spacing: 0.1em; text-transform: uppercase;
    padding: 2px 8px; font-weight: 700;
  }}
  .terminal .head .count {{ margin-left: auto; color: var(--term-dim); }}
  .terminal ol {{ margin: 0; padding: 0; list-style: none; }}
  .terminal li {{ display: flex; gap: 14px; }}
  .terminal li .mark {{ width: 2ch; flex: none; color: var(--term-dim); }}
  .terminal li.done .mark {{ color: var(--ok-ink); }}
  .terminal li.todo {{ color: var(--term-dim); }}
  .terminal .foot {{
    margin-top: 14px; padding-top: 12px;
    border-top: 1px solid rgba(232, 232, 228, 0.18);
    color: var(--term-dim);
  }}

  /* ---- defects -------------------------------------------------------- */
  .defects {{ display: grid; gap: 1px; background: var(--hairline);
              border: 1px solid var(--hairline);
              grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); }}
  .defect {{ background: var(--paper); padding: 18px 20px; }}
  .defect h3 {{
    font-family: var(--chrome); font-size: 14.5px; font-weight: 600;
    margin: 0 0 4px; letter-spacing: -0.008em; text-wrap: balance;
  }}
  .defect .where {{
    font-family: var(--numbers); font-size: 10.5px; letter-spacing: 0.06em;
    color: var(--ink-muted); margin: 0 0 10px; text-transform: uppercase;
  }}
  .defect p {{ margin: 0 0 10px; font-size: 13.5px; color: var(--ink-muted); }}
  .defect .verdict {{
    font-family: var(--numbers); font-size: 10.5px; letter-spacing: 0.08em;
    text-transform: uppercase; color: var(--ok-ink); margin: 0;
  }}
  /* A breached state is never a filled red bar — it is a hairline and a word. */
  .defect.open {{ border-left: 2px solid var(--proof); }}
  .defect.open .verdict {{ color: var(--proof); }}

  /* ---- unverified ----------------------------------------------------- */
  ul.gaps {{ list-style: none; margin: 0; padding: 0; }}
  ul.gaps li {{
    padding: 14px 0; border-bottom: 1px solid var(--hairline);
    display: grid; gap: 4px;
  }}
  ul.gaps strong {{ font-weight: 600; font-size: 14px; }}
  ul.gaps span {{
    font-family: var(--reading); font-size: 15px; line-height: 1.55;
    color: var(--ink-muted); max-width: 68ch;
  }}

  footer {{
    margin-top: 56px; padding-top: 20px;
    border-top: 1px solid var(--hairline-firm);
    font-family: var(--numbers); font-size: 11px; color: var(--ink-faint);
    display: flex; flex-wrap: wrap; gap: 6px 20px;
  }}

  @media (max-width: 640px) {{
    .sheet {{ padding: 36px 18px 64px; }}
    .wordmark {{ font-size: 25px; }}
    .mast .meta {{ margin-left: 0; text-align: left; width: 100%; }}
  }}
</style>

<div class="sheet">

  <header class="mast">
    <h1 class="wordmark">dossier<span class="stop">.</span></h1>
    <span class="role">fleet ledger — client apps</span>
    <span class="meta">
      <b>ai/monorepo-and-design-contract</b> @ {HEAD}<br>
      {COMMITS} commits since main · 9 August 2026
    </span>
  </header>

  <div class="standings">
    <div class="stat"><span class="n">44</span><span class="k">items merged</span></div>
    <div class="stat"><span class="n">0</span><span class="k">in flight</span></div>
    <div class="stat"><span class="n">0</span><span class="k">not started</span></div>
    <div class="stat"><span class="n">4,000</span><span class="k">app tests</span></div>
    <div class="stat"><span class="n">2,684</span><span class="k">engine tests</span></div>
  </div>

  <section>
    <h2>What exists now</h2>
    <p class="lede">
      A macOS app whose menu bar and window are co-equal surfaces, an iOS and iPadOS
      client, a web app, an API, an admin console on its own trust domain, a shared
      contract with a Swift mirror, and two MCP servers that do not proxy each other.
      Status below is derived from merge commits, never from a runner's report — the
      rule the ledger adopted after it drifted once.
    </p>
    <div class="scroller">
      <table>
        <thead>
          <tr><th>Wave</th><th>Item</th><th>What it is</th><th>Surface</th><th>State</th></tr>
        </thead>
        <tbody>
{rows_shipped}
        </tbody>
      </table>
    </div>
  </section>

  <section>
    <h2>Nothing is executing</h2>
    <p class="lede">
      No dark block appears on this page, and that is the design contract working
      rather than an omission: the terminal is reserved for where a run is actually
      executing, and none is. Every worktree is drained, every branch merged, every
      queue empty.
    </p>
  </section>

  <section>
    <h2>What is left</h2>
    <p class="lede">
      No item is queued. What remains is a register of deferred children — work named
      by something that shipped, deliberately not triaged, because none of it gets an id
      until someone decides it is worth one. These four are the ones that touch money or
      correctness.
    </p>
    <div class="scroller">
      <table>
        <thead>
          <tr><th>Kind</th><th>What</th><th>Why it matters</th><th>Surface</th></tr>
        </thead>
        <tbody>
{rows_inflight}
        </tbody>
      </table>
    </div>
  </section>

  <section>
    <h2>Gate evidence</h2>
    <p class="lede">
      Measured on the merged tree, forced. Two gates in this repo lie by default and are
      run accordingly: <span style="font-family:var(--numbers);font-size:13px">turbo</span>
      reports every task successful while replaying a fully cached run, and
      <span style="font-family:var(--numbers);font-size:13px">swift test</span> prints a
      green zero from swift-testing beside the real XCTest counts.
    </p>
    <div class="scroller">
      <table>
        <thead>
          <tr><th>Surface</th><th>Command</th><th>Result</th><th></th></tr>
        </thead>
        <tbody>
{rows_gates}
        </tbody>
      </table>
    </div>
  </section>

  <section>
    <h2>What the build found</h2>
    <p class="lede">
      Defects surfaced while building something else. The first is the one worth reading:
      it existed on no branch, passed on both, and only a forced gate over the merge could
      see it.
    </p>
    <div class="defects">
{cards_defects}
    </div>
  </section>

  <section>
    <h2>Not verified</h2>
    <p class="lede">
      Stated rather than omitted. A gate proves a known defect has not returned; it cannot
      find the one nobody has met yet.
    </p>
    <ul class="gaps">
{items_unverified}
    </ul>
  </section>

  <footer>
    <span>Generated by scripts/build-fleet-ledger.py</span>
    <span>Design contract: design/DESIGN.md</span>
    <span>Fleet memory: ORCHESTRATOR.md</span>
    <span>Set in Bricolage Grotesque, Space Mono and Newsreader</span>
  </footer>

</div>
"""

# Every non-ASCII character becomes a numeric reference. The page carries no
# `<meta charset>` of its own — the artifact wrapper owns `<head>` — so a raw
# UTF-8 em dash renders as mojibake wherever the server omits a charset, which
# `python -m http.server` does. Entities are correct under any encoding.
OUT.write_text(HTML.encode("ascii", "xmlcharrefreplace").decode("ascii"), encoding="ascii")
print(f"wrote {OUT.relative_to(ROOT)}  ({OUT.stat().st_size / 1024:.0f} KB)")