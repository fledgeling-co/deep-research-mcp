# Production image for apps/api: SWC build (same transform as dev boot, BP §15).
FROM node:22-slim AS base
RUN corepack enable
WORKDIR /repo

FROM base AS pruner
COPY . .
RUN npx turbo@latest prune api --docker

FROM base AS builder
COPY --from=pruner /repo/out/json/ .
RUN pnpm install --frozen-lockfile
COPY --from=pruner /repo/out/full/ .
# `turbo prune` carries package.json files, the lockfile, pnpm-workspace.yaml
# and turbo.json — it does NOT carry root configs, and there is no flag that
# makes it. `apps/api/tsconfig.json` extends `../../tsconfig.base.json`, and the
# build now type-checks (spec-DOS-api-build-typecheck), so without this line the
# image build fails on a missing extends target. Verified by inspecting the
# pruned context: it holds only `apps/api` and `packages/contract`.
COPY tsconfig.base.json .
RUN pnpm turbo run build --filter=api

FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /repo/apps/api/dist ./dist
COPY --from=builder /repo/node_modules ./node_modules
CMD ["node", "dist/main.js"]
