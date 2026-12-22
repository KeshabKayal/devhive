# syntax=docker/dockerfile:1.7
#
# DevHive API image (Express + WebSocket + pg-boss worker).
#   docker build -t devhive-api .
#   docker run --rm -p 8080:8080 --env-file apps/backend/.env devhive-api
#
# The image contains no configuration or secrets: everything comes from the
# environment at runtime (Azure App Service "Environment variables" / app settings).
# .dockerignore is an allowlist, so .env files can never be copied in.

ARG NODE_IMAGE=node:22-alpine

# ── 1. Build: install backend + shared (with dev deps) and compile ──
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/backend/package.json apps/backend/
# The frontend manifest is needed only so the lockfile matches; its deps are not installed.
COPY apps/frontend/package.json apps/frontend/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace=shared --workspace=backend --no-audit --no-fund
COPY packages/shared/ packages/shared/
COPY apps/backend/ apps/backend/
RUN npm run build -w shared && npm run build -w backend

# ── 2. Production dependencies only ──
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace=backend --omit=dev --ignore-scripts --no-audit --no-fund

# ── 3. Runtime ──
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app
COPY --from=deps --chown=root:root /app/node_modules ./node_modules
COPY --from=deps --chown=root:root /app/package.json ./package.json
COPY --from=build --chown=root:root /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build --chown=root:root /app/packages/shared/dist ./packages/shared/dist
COPY --from=build --chown=root:root /app/apps/backend/package.json ./apps/backend/package.json
COPY --from=build --chown=root:root /app/apps/backend/dist ./apps/backend/dist

# Files are owned by root and read-only to the app; it runs as the unprivileged "node" user.
USER node
EXPOSE 8080

# Local `docker run` health status. Azure App Service ignores this and uses its own
# Health check setting (path /api/health).
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1

# Exec form: node is PID 1 and receives SIGTERM directly, so the graceful
# shutdown in src/index.ts runs (npm would not forward the signal reliably).
CMD ["node", "apps/backend/dist/index.js"]
