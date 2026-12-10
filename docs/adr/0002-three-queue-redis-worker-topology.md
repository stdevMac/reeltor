# 0002. Consolidate to a 3-Queue Redis Topology and Single Worker Image

- Status: Accepted
- Date: 2026-11-27

## Context

The legacy SaaS topology ran 7 containers across 4 custom images (`web`,
`worker`, `wa-runner`, `migrate`), maintaining **39 separate BullMQ queues** and
**37 worker loops** (~1.8 GB peak RAM). That overhead made running on a small
$4–6/month 2 GB VPS unreliable and doubled deployment complexity on PaaS
platforms.

We considered replacing Redis entirely with Postgres `pg-boss` + `LISTEN/NOTIFY`,
versus keeping `redis:7-alpine` (~30 MB RAM) and consolidating the BullMQ
surface.

## Decision

We keep `redis:7-alpine` and collapse the background plane into **one worker
image (`reeltor-worker`)** serving **3 BullMQ queues + 1 cron scheduler**, with
the messaging engine folded in as an embedded module:

1. **`media` queue (default concurrency `1`)**: video render (`video.render`),
   terminal settlement, photo classify/touch-up, social poster, voice sample.
2. **`imports` queue (default concurrency `2`)**: URL scrape, photo download,
   profile batch expand, paste-text parse, enrich, stale-import sweep.
3. **`notifications` queue (default concurrency `4`)**: viewing request &
   support emails, viewing reminders/notifications, calendar sync, outbound
   messaging & deferred escalations, and periodic maintenance sweeps.

The messaging runtime (`apps/worker/src/messaging/`) starts automatically inside
`reeltor-worker` only when at least one external channel (Telegram or WhatsApp)
is enabled, and `/api/ready` checks messaging health only when enabled. One-shot
database migrations reuse `reeltor-worker` with an overridden command, reducing
published GHCR images to **2** (`reeltor-web` and `reeltor-worker`).

## Consequences

- **Easier:** Total footprint drops to ~500 MB idle RAM (~1.1 GB peak during
  FFmpeg render), running smoothly on a 2 GB VPS; only 2 images to build, sign,
  and upgrade; battle-tested BullMQ retries, backoff, rate limits, and Redis
  pub/sub (`reeltor:settings:invalidated`, `wa:inbound`, `viewing:notify:*`)
  remain intact.
- **Harder:** Operators still run a small Redis 7 container (or managed Key
  Value on Render/Railway) alongside PostgreSQL 16.
- **Accepted:** Default `MEDIA_CONCURRENCY=1` intentionally serialises heavy
  FFmpeg jobs so a 2 GB host never OOM-kills under concurrent video renders.
