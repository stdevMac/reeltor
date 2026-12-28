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

1. In the install directory, set `EVOLUTION_API_KEY` in `.env` (`openssl rand
   -hex 24`; `./install.sh --profile whatsapp-qr` does this step for you), then
   start the optional Apache-2.0 sidecar profile. It
   keeps its session data in a separate `evolution_api` schema of your Postgres
   database:
   ```sh
   docker compose --profile whatsapp-qr up -d
   ```
2. Set `WA_TRANSPORT=evolution`, `EVOLUTION_API_URL=http://evolution:8080`,
   `EVOLUTION_API_KEY=<secret>`, and `EVOLUTION_INSTANCE_NAME=reeltor` (webhook
   target: `http://web:3000/api/whatsapp/evolution/webhook`).
3. Open **`/app/whatsapp`** and scan the QR code.
   The number counts as linked once Evolution reports the scan, not when you
   press Connect.

---

## Switching Between Evolution and Meta

An upgrade needs nothing from anybody: whoever was connected stays connected.

When the worker starts with Evolution, it asks about every phone. One that is
still linked is connected by itself, also after a change of provider, and one
that was unlinked while the worker was off is shown as disconnected. Without an
answer nothing changes, and it asks again every minute.

Otherwise a connection belongs to the provider it was made with. After you change
`WA_TRANSPORT`, `/app/whatsapp` says "not connected" to everyone who was on the
other one, and each of them presses **Connect** again (and scans the code, with
Evolution). Until then their buyers get no WhatsApp from Realtor, and their own
alerts arrive by email. An agent who never connected anything can use the Meta
number of the server settings right away, unless a teammate connected it.

- **Disconnect** stays off after a restart or a change of settings, until that
  agent presses **Connect**.
- While the provider is only unreachable, a linked phone stays linked and the
  worker keeps trying.
- An agent whose personal number is the number buyers write to is told by email:
  a number cannot write to itself.

---

## Answering Buyers from Your Own Phone

With WhatsApp on, save your personal number in your profile: alerts arrive there
and you answer from there. Changes to the number, name, language or time zone
apply from the next message on, without a restart.

- **Name the chat** by quoting its alert or by writing its code first: `#A3F`,
  `#a3f` or `[#A3F]`. The buyer never sees the code. A code that belongs to none
  of your chats is not guessed: you are asked which one you mean. A message that
  starts with `#` and three letters or digits counts as one with a code.
- **Without a code or a quote**, the message goes to the only buyer waiting. With
  several, you are asked.
- `/take`, `/handback`, `/pause` and `/resume` follow the same rules. `/help`
  lists every command.
- **A visit already booked**: a buyer who wants to cancel or move it, cannot come,
  asks when it is or writes about "the visit" goes to you. The visit stays as it is until you or the
  buyer change it.
- **Web chat questions passed on to you** show as waiting in the dashboard and
  under "Needs agent" until you answer by hand or take the chat over. The
  assistant, if there is one, keeps answering what it can.
- **Drafts waiting for your OK** belong to one property. When the buyer moves on
  to another, the draft is discarded and you are told.
- **Numbers from a buyer** ("2") pick a visit time or a property only as the
  answer to the assistant's own list. Once you write to them, from your phone or
  the inbox, a number is an answer to you and books nothing.
- **"How did the visit go?"** Quote that message and answer `1`, `2` or `3`, or in
  words ("no show", "no vino", "não veio"): it is recorded on that visit, and you
  get a confirmation that names it. Without a quote the answer only counts when
  one visit is waiting for it and no buyer is waiting for you. A bare "yes" never
  records anything.

## When a Message Cannot Be Delivered

| What happened | What Reeltor does |
|---|---|
| The provider refuses it (a 4xx, a closed 24-hour window, a channel that is off) | An alert or viewing notice for you is emailed instead. If a buyer was to get a viewing notice, you are told so you can write to them. A reply from the inbox is marked as not delivered. |
| Rate limit, or the provider could not be reached | Retried; if a viewing notice still does not go out, you are emailed. |
| Timeout, dropped connection or a 5xx after sending | It may have arrived, so it is not sent again. An alert or viewing notice for you is also emailed. |

A reply from the inbox is refused right away when the chat's channel is switched
off in Settings.

---

## Readiness Check Behaviour

When `WA_TRANSPORT=disabled` and `TELEGRAM_BOT_TOKEN` is unset, the messaging
runtime stays dormant and `GET /api/ready` does not require a messaging
heartbeat.
