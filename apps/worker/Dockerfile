# syntax=docker/dockerfile:1.7
# Multi-arch Node 26 LTS image for reeltor-worker (linux/amd64, linux/arm64).
# Runs the consolidated BullMQ worker (media, imports, notifications, cron
# scheduler, and optional messaging engine) AND serves as the one-shot runner
# for database migrations (`migrate.ts up`), demo seeding, and admin CLI.
#
# Default target (`runner`) ships NO Chromium (~450 MB saved). Operators who
# explicitly opt in to headless browser scraping can build `--target runner-chromium`.

FROM node:26-alpine AS deps
WORKDIR /repo
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN apk upgrade --no-cache && npm install -g corepack@0.34.6 && corepack enable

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
    pnpm install --filter worker... --prod --frozen-lockfile --store-dir=/pnpm/store

FROM deps AS deploy
COPY packages ./packages
COPY apps/worker ./apps/worker
COPY scripts/admin-cli.ts ./scripts/admin-cli.ts
COPY LICENSE* NOTICE* ./
RUN mkdir -p /licenses \
    && for f in LICENSE NOTICE; do [ -f "$f" ] && cp "$f" /licenses/; done \
    && true
RUN --mount=type=bind,source=.,target=/src-ctx \
    if [ -d /src-ctx/LICENSES ]; then cp -R /src-ctx/LICENSES /licenses/LICENSES; fi

RUN --mount=type=cache,id=reeltor-pnpm-store,target=/pnpm/store \
    pnpm --store-dir=/pnpm/store --filter worker deploy --prod /prod/worker \
    && mkdir -p /prod/worker/scripts \
    && cp ./scripts/admin-cli.ts /prod/worker/scripts/admin-cli.ts

# ── Default lean target (NO Chromium, ~450 MB smaller) ────────────────────────
FROM node:26-alpine AS runner

# Alpine ffmpeg provides xfade for Ken-Burns / AI video assembly.
# Fonts: font-dejavu + font-noto (permissive font stack).
ENV NODE_ENV=production \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    STORAGE_DIR=/data/storage \
    WORKER_CONCURRENCY=1 \
    MEDIA_CONCURRENCY=1 \
    IMPORTS_CONCURRENCY=2 \
    NOTIFICATIONS_CONCURRENCY=4

WORKDIR /app

RUN apk upgrade --no-cache \
    && apk add --no-cache \
      ca-certificates \
      ffmpeg \
      font-dejavu \
      font-noto \
      freetype \
      harfbuzz \
    && ffmpeg -hide_banner -filters | grep -E '\bxfade\b'

COPY --from=deploy --chown=node:node /prod/worker ./
COPY --from=deploy /licenses/ /usr/share/doc/reeltor/
# Demo listings can be rendered too, so the worker needs their photos.
COPY --chown=node:node apps/web/public/samples/demo ./public/samples/demo

RUN mkdir -p /data/storage \
    && chown node:node /app /data/storage

USER node

# One-shot commands using this same image:
#   migrate:   node_modules/.bin/tsx node_modules/@reeltor/db/src/migrate.ts up
#   demo seed: node_modules/.bin/tsx node_modules/@reeltor/db/src/demo/seed-cli.ts
#   admin CLI: node_modules/.bin/tsx scripts/admin-cli.ts <command>
CMD ["node_modules/.bin/tsx", "src/index.ts"]

# Unhealthy when the heartbeat is older than 45s, or when a video has been
# waiting for more than 4 hours (a long queue is normal; a stuck one is not).
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD ["node", "src/healthcheck.mjs", "reeltor:worker:heartbeat", "45000", "14400000"]

# ── Optional Chromium target (build with --target runner-chromium) ────────────
FROM runner AS runner-chromium
USER root
RUN apk add --no-cache chromium nss \
    && chromium-browser --version
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium-browser
USER node
