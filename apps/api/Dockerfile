# syntax=docker/dockerfile:1
# API and worker image. Build from the repo root:
#   docker build -f apps/api/Dockerfile --target api -t smartupi-api .
#   docker build -f apps/api/Dockerfile --target worker -t smartupi-worker .
# glibc (bookworm) rather than alpine: argon2's prebuilt binary and Prisma's engines are safest there.

FROM node:22.23.5-bookworm-slim AS base
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@10.34.9
WORKDIR /repo

# Dependencies first, from the lockfile only, so code changes do not reinstall them.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/sdk/package.json packages/sdk/
COPY e2e/package.json e2e/
RUN pnpm install --frozen-lockfile --filter "@upi/api..."

FROM deps AS build
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @upi/shared build \
  && pnpm --filter @upi/api exec prisma generate \
  && pnpm --filter @upi/api build

# One runtime image for api, worker and the one-off migrate job. It keeps the Prisma CLI (a dev dependency),
# which `prisma migrate deploy` needs; the trade-off is a larger image.
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build --chown=node:node /repo /repo
WORKDIR /repo/apps/api
USER node

FROM runtime AS worker
# Healthy while the worker touched its heartbeat file in the last 60 s (it does every 15 s).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "const fs = require('fs'); try { process.exit(Date.now() - fs.statSync('/tmp/smartupi-worker-heartbeat').mtimeMs < 60000 ? 0 : 1) } catch { process.exit(1) }"]
CMD ["node", "dist/worker.js"]

FROM runtime AS api
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "dist/main.js"]
