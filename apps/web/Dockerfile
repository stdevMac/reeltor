# syntax=docker/dockerfile:1.7
# Multi-arch Node 26 LTS image for reeltor-web (linux/amd64, linux/arm64).
# Zero build-time NEXT_PUBLIC_* or secret ENVs: one published image serves any
# domain with runtime configuration via environment variables and encrypted DB
# instance_settings. Dependabot tracks base image updates.

FROM node:26-alpine AS deps
RUN apk upgrade --no-cache && apk add --no-cache libc6-compat
RUN npm install -g corepack@0.34.6 && corepack enable
WORKDIR /repo
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# .npmrc carries public-hoist-pattern rules (sharp/satori/tailwindcss/etc.)
# required by Next standalone builds. Must be present before pnpm install.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* tsconfig.base.json .npmrc ./
COPY patches ./patches
COPY apps/web/package.json ./apps/web/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY packages/agent/package.json ./packages/agent/package.json
COPY packages/conversation/package.json ./packages/conversation/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/i18n/package.json ./packages/i18n/package.json
COPY packages/listings/package.json ./packages/listings/package.json
COPY packages/media/package.json ./packages/media/package.json
COPY packages/messaging/package.json ./packages/messaging/package.json
COPY packages/scheduling/package.json ./packages/scheduling/package.json
COPY packages/scrapers/package.json ./packages/scrapers/package.json
COPY packages/storage-notify/package.json ./packages/storage-notify/package.json

RUN --mount=type=cache,id=reeltor-pnpm-store,target=/pnpm/store \
    pnpm install --filter web... --frozen-lockfile --store-dir=/pnpm/store

FROM deps AS build
COPY packages ./packages
COPY apps/web ./apps/web
# Stage legal notices if present in build context so runner always ships them.
COPY LICENSE* NOTICE* ./
RUN mkdir -p /licenses \
    && for f in LICENSE NOTICE; do [ -f "$f" ] && cp "$f" /licenses/; done \
    && true
RUN --mount=type=bind,source=.,target=/src-ctx \
    if [ -d /src-ctx/LICENSES ]; then cp -R /src-ctx/LICENSES /licenses/LICENSES; fi

ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS=--max-old-space-size=1280 \
    NEXT_BUILD_CPUS=1 \
    NEXT_DISABLE_WEBPACK_CACHE=1 \
    RAYON_NUM_THREADS=1

# Zero build-time NEXT_PUBLIC_* args and zero secret ENV layers.
# DATABASE_URL is scoped strictly to the build RUN command so schema parsing
# succeeds without baking any placeholder into the final image layers.
# Typecheck uses tsconfig.build.json (app source only, excluding test suites)
# so self-hosted `--build` runs cleanly on 2-4 GB VPSes and laptops.
RUN DATABASE_URL=postgres://placeholder:placeholder@localhost:5432/placeholder \
    pnpm -F web exec tsc -p tsconfig.build.json --noEmit
RUN DATABASE_URL=postgres://placeholder:placeholder@localhost:5432/placeholder \
    NEXT_SKIP_TYPECHECK=1 pnpm -F web build
# Loaded at runtime by the text renderer; a missing file only shows up later.
RUN find apps/web/.next/standalone -name hb.wasm | grep -q .

FROM node:26-alpine AS runner
WORKDIR /app

# HOSTNAME=0.0.0.0 ensures Next standalone listens on all container interfaces
# (Docker defaults HOSTNAME to the container ID, which breaks localhost probes).
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    STORAGE_DIR=/data/storage

RUN apk upgrade --no-cache && apk add --no-cache ca-certificates libc6-compat

# Run as the built-in non-root `node` user (uid 1000, gid 1000), matching
# reeltor-worker so both containers share /data/storage cleanly.
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
COPY --from=build --chown=node:node /repo/packages/media/fonts ./apps/web/fonts
COPY --from=build --chown=node:node /repo/packages/db/migrations ./db/migrations
COPY --from=build --chown=node:node /repo/packages/db/src/migrate.ts ./db/src/migrate.ts
COPY --from=build /licenses/ /usr/share/doc/reeltor/

RUN mkdir -p ./apps/web/.next/cache /data/storage \
    && chown -R node:node ./apps/web/.next /data/storage

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
    CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1

CMD ["node", "apps/web/server.js"]
