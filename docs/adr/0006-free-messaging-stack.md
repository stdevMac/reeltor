# 0006. Free-First Messaging Stack (Web Chat, Telegram, Meta Cloud, Evolution)

- Status: Accepted
- Date: 2026-11-27

## Context

The legacy SaaS depended on Kapso (`@kapso/whatsapp-cloud-api`, ~$10/mo/seat)
for WhatsApp messaging and kept buyer web chats read-only in the agent inbox.
Requiring a paid third-party WhatsApp BSP breaks the $0.00 self-hosting promise
and introduces a commercial dependency into an open-source codebase.

## Decision

We remove `@kapso/whatsapp-cloud-api` completely and ship a layered, free-first
messaging architecture in `packages/messaging` + `apps/worker/src/messaging`:

1. **Built-in 2-way Web Chat (always on, $0, 0 accounts)**: Every public listing
   page embeds live buyer chat (`POST /api/listing-chat`,
   `GET /api/listing-chat/[sessionId]`), and agents reply directly from
   `/app/inbox` via the unified `POST /api/inbox/reply` route.
2. **Telegram Bot (`TELEGRAM_BOT_TOKEN`, $0 forever)**: Configured in 30 seconds
   via `@BotFather`. Defaults to `TELEGRAM_MODE=polling`, so it works even on
   `localhost` or behind NAT with zero public domain/HTTPS; supports webhook
   mode (`/api/telegram/webhook`) with `TELEGRAM_WEBHOOK_SECRET` in production.
3. **Official Meta WhatsApp Cloud API (`WA_TRANSPORT=meta-cloud`)**: Direct
   Graph API integration (`POST/GET /api/whatsapp/webhook`) with
   `X-Hub-Signature-256` verification, `hub.challenge` handshake, and media
   download. Apache-2.0 clean, official Meta API, with 1,000 free user-initiated
   service conversations per month and zero BSP markup.
4. **Optional Evolution API QR Sidecar (`WA_TRANSPORT=evolution`,
   `--profile whatsapp-qr`)**: Thin REST/webhook adapter
   (`/api/whatsapp/evolution/webhook`) talking to an optional Apache-2.0
   Evolution API container for operators who explicitly choose QR-code pairing,
   accompanied by a clear Meta Terms of Service warning in the UI and docs.

## Consequences

- **Easier:** Every self-hoster gets instant 2-way buyer communication on day
  one without Meta Business verification or BSP bills, and can add Telegram or
  official WhatsApp Cloud API at any time from the Settings UI.
- **Harder:** Official WhatsApp Cloud API requires a dedicated phone number
  registered in Meta Business Manager (it does not support WhatsApp mobile app
  coexistence without a BSP), and Evolution QR carries unofficial-client ToS
  risk.
- **Accepted:** `WA_TRANSPORT=disabled` is the safe default; operators opt into
  WhatsApp explicitly after reviewing the trade-offs in
  `docs/self-hosting/messaging.md`.
