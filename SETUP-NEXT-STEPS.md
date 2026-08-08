# Dossier — setup, the manual part

scaffold.sh did everything it can do without sudo or your accounts. What remains:

## 1. Hosts + Caddy (needs sudo — run these yourself)

```bash
sudo sh -c 'printf "127.0.0.1 dossier.local\n127.0.0.1 api.dossier.local\n127.0.0.1 admin.dossier.local\n" >> /etc/hosts'
sed '/^{/,/^}/d' "/private/tmp/claude-501/-Users-lukerhodes-Dev/05c590a8-9112-44ac-b2f0-221ef5cd2468/scratchpad/scaffold/dossier/Caddyfile" | sudo tee /opt/homebrew/etc/caddy/conf.d/dossier.caddy >/dev/null
sudo caddy reload --config /opt/homebrew/etc/Caddyfile   # or: sudo brew services start caddy
```

## 2. Vercel

```bash
cd /private/tmp/claude-501/-Users-lukerhodes-Dev/05c590a8-9112-44ac-b2f0-221ef5cd2468/scratchpad/scaffold/dossier/apps/web && vercel link
```

## 3. Release path (TestFlight / App Store / notarized DMG)

Debug/simulator builds need nothing. For release:
- Create an App Store Connect API key (Users & Access → Integrations) and fill `apps/<platform>/fastlane/.env` (ASC_KEY_ID / ASC_ISSUER_ID / ASC_KEY_PATH / DEVELOPMENT_TEAM — copy from fastlane/.env.example).
- TestFlight: `cd apps/ios && bundle install && bundle exec fastlane beta` (same lane exists for apps/macos MAS builds).
- Direct mac distribution: `apps/macos/scripts/sign.sh` → `notarize.sh` (one-time: `xcrun notarytool store-credentials notary`) → `build-dmg.sh`.

## Testing

- Web e2e (Playwright): one-time `pnpm --filter web exec playwright install chromium`, then `pnpm --filter web test:e2e`. Build suites with the acceptance-e2e skill.
- API unit (jest + @swc/jest): `pnpm --filter api test`.

## Secrets (1Password)

apps/web/.env.local is seeded with OP_ACCOUNT=rhodes-family.1password.com / OP_VAULT=Dossier. Add op:// references for each secret and run `scripts/env-pull.sh` to resolve them via the op CLI (values go straight to the file).

## 4. Data services

Fill MONGODB_URI and REDIS_URL in apps/web/.env.local (or `docker compose -f docker-compose.dev.yml up` for local Mongo+Redis).

## Auth & email

- Generate secrets into apps/web/.env.local: `openssl rand -base64 32` for JWT_SECRET (and ADMIN_JWT_SECRET in apps/admin/.env.local).
- Resend: verify the sender domain, set RESEND_API_KEY + RESEND_FROM_EMAIL. Until then the code email will fail — use the Dev login button on /login (non-prod only).
- Admin: set ADMIN_EMAILS (comma-separated allowlist) in apps/admin/.env.local.

## Push (APNs)

Create a .p8 key (Apple Developer → Keys → APNs), then fill APNS_KEY_ID / APNS_TEAM_ID / APNS_PRIVATE_KEY_B64 (base64 of the .p8) / APNS_BUNDLE_ID in apps/web/.env.local. Sandbox first (APNS_ENVIRONMENT=sandbox).

## Vercel dashboard

vercel.json already pins regions to syd1 with a /api/health warm cron. In the dashboard (Project Settings → Functions), set Function CPU to **Performance** — that tier is not expressible in vercel.json.

## GitHub

The remote is set to git@github.com:fledgeling-co/dossier.git. Create it and push:
```bash
gh repo create fledgeling-co/dossier --private --source "/private/tmp/claude-501/-Users-lukerhodes-Dev/05c590a8-9112-44ac-b2f0-221ef5cd2468/scratchpad/scaffold/dossier" --push
```

## Design system

Bootstrap DESIGN.md from the chosen reference before the first UI feature: run the design-md-from-website skill against https://dossier.fledgeling.app (it measures real computed styles).

## Finally

- `cd /private/tmp/claude-501/-Users-lukerhodes-Dev/05c590a8-9112-44ac-b2f0-221ef5cd2468/scratchpad/scaffold/dossier && pnpm dev` then open http://dossier.local
- Bootstrap DESIGN.md (the visual source of truth) with the design-md-from-website or design-craft skill before the first UI feature.
- Add this project to ~/Dev/ARMADA.md with the armada-sync skill.
