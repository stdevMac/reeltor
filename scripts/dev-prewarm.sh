#!/usr/bin/env bash
# Pre-warm the Next.js dev server's per-route lazy compile so screenshots
# and CI smoke checks don't trip over the first request to each path.
#
# Issuing the dashboard URL while the route is mid-compile blocks every
# subsequent request for ~30s and can return empty bodies (BUG-5). This
# script hits each interesting URL serially with a generous timeout so
# Next compiles them in order, then exits clean.
#
# Usage:   saas/scripts/dev-prewarm.sh [host]   (default host: http://localhost:3000)

set -eu

HOST="${1:-http://localhost:3000}"
LOCALES=("en" "es-AR" "pt-BR")

# Public marketing surfaces.
PUBLIC_PATHS=(
  ""
  "/pricing"
  "/u/emily-chen-nyc"
  "/u/mateo-iglesias-ba"
  "/u/luana-ferreira-sp"
)

# Authenticated app surfaces (DEV_BYPASS_AUTH=1 maps locale → seeded agent).
APP_PATHS=(
  "/app/listings"
  "/app/listings/new"
  "/app/inbox"
  "/app/leads"
  "/app/billing"
  "/app/settings"
)

hit() {
  local url="$1"
  printf '  %s … ' "$url"
  local start end code
  start=$(date +%s)
  code=$(curl -sS -o /dev/null --max-time 60 -w '%{http_code}' "$url" || echo '000')
  end=$(date +%s)
  printf '%s (%ss)\n' "$code" "$((end - start))"
}

echo "▸ Pre-warming ${HOST}"
for locale in "${LOCALES[@]}"; do
  echo "  locale: ${locale}"
  for path in "${PUBLIC_PATHS[@]}"; do
    hit "${HOST}/${locale}${path}"
  done
  for path in "${APP_PATHS[@]}"; do
    hit "${HOST}/${locale}${path}"
  done
done
echo "Done."
