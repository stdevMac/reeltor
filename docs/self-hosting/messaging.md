# Buyer Messaging (Web Chat, Telegram & WhatsApp)

Realtor includes **2-way buyer messaging out of the box at $0.00**, with
optional Telegram and WhatsApp transports handled inside the consolidated
`reeltor-worker` container (`apps/worker/src/messaging/`).

## Channel Comparison

| Channel | Cost | Setup Time | Public HTTPS Needed? | Official ToS? |
| --- | --- | --- | --- | --- |
| **Built-in 2-Way Web Chat** | **$0** | 0 min (always on) | No | Yes |
| **Telegram Bot** | **$0** | 30 sec (`@BotFather`) | No (`polling` default) / Yes (`webhook`) | Yes |
| **Meta WhatsApp Cloud API** | **$0** (1,000 free service convs/mo) | 10–15 min (Meta Developer App) | Yes | Yes (official) |
| **Evolution API QR Sidecar** | **$0** (self-hosted) | 2 min (`--profile whatsapp-qr`) | Internal only | **No** (unofficial QR automation; Meta ban risk) |

---

## 1. Built-in 2-Way Web Chat (Always On)

Every public listing page (`/u/<agent>/listings/<slug>` and `/p/<slug>`) embeds
a buyer chat panel (`POST /api/listing-chat`,
`GET /api/listing-chat/[sessionId]`).

- If an LLM is configured, the assistant qualifies the buyer and offers open
  viewing slots. Without an LLM, it answers factual property details and
  collects contact details honestly.
- Agents see every web conversation in **`/app/inbox`** and reply directly in
  real time (`POST /api/inbox/reply`).

---

## 2. Telegram Bot (`TELEGRAM_BOT_TOKEN`)

1. Message `@BotFather` on Telegram → `/newbot` → copy the bot token.
2. Paste `TELEGRAM_BOT_TOKEN` in **Settings → Integrations & Keys → Telegram**
   (or `.env`) and click **Test Connection**.
3. Mode options:
   - **`TELEGRAM_MODE=polling`** *(default)*: Works immediately on `localhost`
     or behind NAT with zero webhook setup.
   - **`TELEGRAM_MODE=webhook`**: Set `TELEGRAM_WEBHOOK_SECRET` (random 32+
     char string) and register `${APP_URL}/api/telegram/webhook` with Telegram's
     `setWebhook` API passing `secret_token`.

---

## 3. Official Meta WhatsApp Cloud API (`WA_TRANSPORT=meta-cloud`)

Best for production brokerages that want official Meta compliance and zero BSP
monthly fees:

1. Create a Meta Developer app with the **WhatsApp** product and attach a
   dedicated business phone number.
2. Collect:
   - `WA_META_ACCESS_TOKEN` (permanent System User token from Business Settings)
   - `WA_META_PHONE_NUMBER_ID`
   - `WA_META_APP_SECRET` (used to verify `X-Hub-Signature-256` on webhooks)
   - `WA_META_VERIFY_TOKEN` (any strong random string you choose)
3. Set `WA_TRANSPORT=meta-cloud` and the four credentials in **Settings →
   Integrations & Keys → WhatsApp** (or `.env`).
4. In Meta's WhatsApp Webhook settings, set:
   - Callback URL: `${APP_URL}/api/whatsapp/webhook`
   - Verify Token: your `WA_META_VERIFY_TOKEN`
   - Subscribe to the `messages` field.

---

## 4. Optional Evolution API QR Sidecar (`WA_TRANSPORT=evolution`)

> **Meta Terms of Service Warning:** QR-code WhatsApp automation uses an
> unofficial protocol client. Meta may throttle or ban numbers used for
> automated outreach. Use a non-critical number or prefer Web Chat, Telegram, or
> the official Meta Cloud API above.

1. Set `EVOLUTION_API_KEY` in `deploy/.env` (`openssl rand -hex 24`; `install.sh`
   already generated one), then start the optional Apache-2.0 sidecar profile. It
   keeps its session data in a separate `evolution_api` schema of your Postgres
   database:
   ```sh
   docker compose -f deploy/docker-compose.yml --profile whatsapp-qr up -d
   ```
2. Set `WA_TRANSPORT=evolution`, `EVOLUTION_API_URL=http://evolution:8080`,
   `EVOLUTION_API_KEY=<secret>`, and `EVOLUTION_INSTANCE_NAME=reeltor` (webhook
   target: `http://web:3000/api/whatsapp/evolution/webhook`).
3. Open **`/app/whatsapp`** and scan the QR code.

---

## Readiness Check Behaviour

When `WA_TRANSPORT=disabled` and `TELEGRAM_BOT_TOKEN` is unset, the messaging
runtime stays dormant and `GET /api/ready` does not require a messaging
heartbeat.
