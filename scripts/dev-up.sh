#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v pnpm >/dev/null; then
  echo "pnpm not installed. Run: corepack enable pnpm" >&2
  exit 1
fi

echo "→ Bringing up postgres + redis…"
docker compose up -d postgres redis

echo "→ Waiting for postgres to be ready…"
for i in $(seq 1 20); do
  if docker compose exec -T postgres pg_isready -U reeltor >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "→ Applying SQL migrations…"
DATABASE_URL=${DATABASE_URL:-postgres://reeltor:reeltor@localhost:5433/reeltor} \
  pnpm -F @reeltor/db migrate

echo
echo "Dev infra up. Next:"
echo "  pnpm dev        # Next.js on :3000"
echo "  pnpm worker     # BullMQ consumer"
