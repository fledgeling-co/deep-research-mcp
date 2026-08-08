# Dossier — setup, the manual part

The one-time steps. Durable deployment knowledge lives in
[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) and is not repeated here; the launch mile
is [`docs/LAUNCH.md`](docs/LAUNCH.md).

**Two lists, and the difference between them is the point.** A step that was run and
a step that merely appears in a checklist look identical in a document that renders
them the same way. Every verdict below names the check that produced it, so it can
be re-run rather than believed. Checked 9 August 2026; run the checks again before
trusting an old verdict.

All commands are relative to the repo root.

---

## Run — verified, nothing to do

| Step | Evidence |
|---|---|
| **The monorepo is installed and gated.** `pnpm gate` covers lint, typecheck and build across the workspace; `pnpm gate:all` adds tests, the Swift targets and the published engine | root `package.json` scripts; `.husky/pre-push` exists, so the gate is wired per clone |
| **The GitHub repo exists and `main` is pushed** | `git remote -v` → `git@github.com:fledgeling-co/dossier-research-mcp.git`; `git ls-remote --heads origin` returns `main`. Note the name: the scaffold said `fledgeling-co/dossier`, which is not this repo |
| **`apps/web/.env.local` is seeded** with the 1Password references (`OP_ACCOUNT`, `OP_VAULT`) and the app origin | the file exists; `scripts/env-pull.sh` resolves `op://` references through the `op` CLI |
| **Docker Compose for local Mongo and Redis is committed** | `docker-compose.dev.yml` |
| **A repo-local `Caddyfile` is committed** so the repo can be run standalone | `Caddyfile` at the root |
| **`DESIGN.md` is bootstrapped and is now binding** | `design/DESIGN.md`, derived and verified against the reference site's own tokens, extended for the native platforms, and gated by `design-review` across six mocks |
| **Fastlane lanes exist for both Apple targets** | `apps/ios/fastlane/Fastfile`, `apps/macos/fastlane/Fastfile`, each with an `Appfile` and a `.env.example` |
| **The direct-distribution scripts exist** | `apps/macos/scripts/sign.sh`, `notarize.sh`, `build-dmg.sh`, `build.sh`, `gate.sh` |
| **Playwright is wired and its browser is installed on this machine** | `apps/web/package.json` has `test:e2e`; suites exist under `apps/web/e2e/`; a chromium build is present in the shared `ms-playwright` cache. A fresh clone on another machine still needs the install below |
| **`vercel.json` is configured** — `syd1`, a `/api/health` warm cron, `turbo-ignore` | `apps/web/vercel.json`. The dashboard half of it is still open, below |

---

## Open — needs you

### 1. Hosts and Caddy (needs sudo)

Not run: `/etc/hosts` contains no `dossier` entry, and the machine's Caddy
`conf.d/` holds only unrelated projects.

```bash
sudo sh -c 'printf "127.0.0.1 dossier.local\n127.0.0.1 api.dossier.local\n127.0.0.1 admin.dossier.local\n" >> /etc/hosts'
sed '/^{/,/^}/d' Caddyfile | sudo tee /opt/homebrew/etc/caddy/conf.d/dossier.caddy >/dev/null
sudo caddy validate --config /opt/homebrew/etc/Caddyfile
sudo caddy reload --config /opt/homebrew/etc/Caddyfile   # or: sudo brew services start caddy
```

The `sed` is not decoration. The machine `Caddyfile` already owns the global block
and Caddy requires globals to come first, so an imported `conf.d/*.caddy` carrying
its own `{ … }` fails validation (BP §20).

### 2. Vercel

Not run: there is no `apps/web/.vercel`.

```bash
pnpm --filter web exec vercel link
```

Then in the dashboard, Project Settings → Functions, set Function CPU to
**Performance** — that tier cannot be expressed in `vercel.json`. Deploys require
git author `luke@rhodes.gg`, and the CLI reports the BLOCKED state as UNKNOWN, so
check the dashboard when a deploy stalls.

### 3. Push the app work

`git ls-remote` shows only `main` on the remote. Every client app built by this
fleet lives on the local `ai/monorepo-and-design-contract` and its feature branches.
Nothing deploys, and no CI or preview exists, until that branch is pushed.

### 4. Data services

`apps/web/.env.local` carries no `MONGODB_URI` and no `REDIS_URL`. Either fill them,
or run the local stack:

```bash
docker compose -f docker-compose.dev.yml up
```

An in-memory KV fallback is dev-only; production must fail loudly on a missing
`REDIS_URL` rather than silently degrade auth (BP §5, CP §6.8).

### 5. Auth secrets and email

All empty in `apps/web/.env.local`.

```bash
openssl rand -base64 32   # JWT_SECRET (apps/web/.env.local)
openssl rand -base64 32   # ADMIN_JWT_SECRET (apps/admin/.env.local — the file does not exist yet)
```

- **Resend**: verify the sender domain, then set `RESEND_API_KEY` and
  `RESEND_FROM_EMAIL`. Until then the sign-in code email fails; use the Dev login
  button on `/login`, which is non-production only and resolved server-side.
- **Admin**: `apps/admin/.env.local` does not exist. Create it with a distinct
  `ADMIN_JWT_SECRET` and an `ADMIN_EMAILS` allowlist. Distinct trust domains use
  distinct secrets: a user-side compromise must not mint admin tokens.

### 6. Push (APNs)

All four keys empty. Create a `.p8` in Apple Developer → Keys → APNs, then set
`APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY_B64` (base64 of the `.p8`) and
`APNS_BUNDLE_ID`. `APNS_ENVIRONMENT` is already `sandbox`; keep it there first.

Push is not cosmetic here — the clarifying-question interaction and the
budget-approach warning both ride it.

### 7. Billing keys

`DOS-auth-billing` added Stripe and StoreKit keys to `.env.example` and they are
unset. Neither till has been exercised against a live provider; the Apple webhook's
accepting path in particular has only ever been tested through its refusals, because
verifying it needs an Apple-signed payload.

### 8. Release path (TestFlight / App Store / notarised DMG)

Debug and simulator builds need nothing. For release:

- **App Store Connect API key** — Users & Access → Integrations. Fill
  `apps/<platform>/fastlane/.env` from the committed `.env.example`
  (`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_PATH`, `DEVELOPMENT_TEAM`). Neither
  `.env` exists yet; only the examples do.
- **TestFlight** — `cd apps/ios && bundle install && bundle exec fastlane beta`.
  The same lane exists for the `apps/macos` MAS build.
- **Notarisation credentials are not stored on this machine** — `xcrun notarytool
  history --keychain-profile notary` returns *no Keychain password item found*. Run
  `xcrun notarytool store-credentials notary` once before `apps/macos/scripts/notarize.sh`.

### 9. Testing, on a fresh clone

```bash
pnpm --filter web exec playwright install chromium   # once per machine
pnpm --filter web test:e2e
pnpm --filter api test
```

### 10. Refresh the portfolio manifest

The `~/Dev/ARMADA.md` entry for this repo says *"apps design contract complete, no
implementation started"*. Four waves have merged since. Run the `armada-sync` skill
against this repo.

### 11. Launch

`docs/LAUNCH.md` owns the rest, and most of it is blocked on one thing: neither
`dossier.fledgeling.app` nor `app.dossier.fledgeling.app` resolves. The parent
domain is registered and already serving from Vercel, so this is DNS plus a Vercel
domain attachment, not a purchase. Start there.
