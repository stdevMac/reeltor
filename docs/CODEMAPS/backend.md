<!-- Updated: 2026-12-27 | Token estimate: ~1600 | OSS REST routes + 3-queue worker -->

# Backend

Next.js 15 App Router route handlers in `apps/web/src/app/api/**/route.ts`,
server actions in `apps/web/src/app/[locale]/app/**/_actions.ts`, and the
consolidated BullMQ worker + messaging runtime in `apps/worker/src/`.

## REST Routes (`apps/web/src/app/api/`)

### Instance, Health & First-Run Setup
```text
GET    /api/health                               Liveness probe (200 OK)
GET    /api/ready                                Readiness probe (Postgres, Redis, worker heartbeat; messaging if enabled)
GET    /api/instance                             Public non-secret runtime branding, auth providers, captcha & capabilities
GET    /api/setup                                Setup status (404 once any user exists)
POST   /api/setup                                First-admin bootstrap under pg_advisory_xact_lock (404 once any user exists)
GET    /api/session-status                       Current authenticated session & role status
GET    /api/captcha/challenge                    Self-hosted ALTCHA SHA-256 PoW challenge generator
```

### Auth & User Account
```text
GET/POST /api/auth/[...nextauth]                 Auth.js v5 (Credentials scrypt + optional Google OAuth + optional Email magic link)
POST   /api/auth/register                        Registration endpoint enforcing REGISTRATION_MODE=invite|open|closed + password policy (a team join link stands in for the invite code)
POST   /api/auth/forgot-password                 Request single-use Redis-backed password reset token via EmailTransport
POST   /api/auth/reset-password                  Redeem password reset token, update password hash & bump sessionVersion
GET/PATCH /api/me                                Current user profile
GET    /api/me/export                            JSON account data export
GET    /api/me/export/conversations.csv          CSV export of buyer conversations
GET    /api/me/export/leads.csv                  CSV export of CRM leads
DELETE /api/me/delete                            Account deletion & cleanup enqueue
GET/POST /api/email/unsubscribe                  Signed one-click email unsubscribe
```

### Admin & Runtime Settings
```text
GET/PATCH /api/admin/settings                    Read masked / update AES-256-GCM instance_settings + Redis pub/sub invalidation
POST   /api/admin/integrations/:group/test       SSRF-protected live Test Connection for llm|storage|email|telegram|whatsapp|video|tts|google_calendar|geocoding
GET/POST/DELETE /api/admin/invites               Manage registration invite codes (REGISTRATION_MODE=invite)
DELETE /api/admin/users/:id                      Admin account deletion
POST   /api/admin/users/:id/resend               Resend onboarding / verification email
POST   /api/admin/videos/:id/retry               Re-enqueue failed video render
GET/POST /api/admin/manual-deliveries/:messageId Inspect/retry manual outbound message delivery
GET/POST /api/admin/viewing-deliveries/:outboxId Inspect/retry viewing notification delivery
GET/POST /api/admin/photo-classifications/:photoId Inspect/retry photo classification
GET/POST /api/admin/ops-requests/:requestId      Admin ops request review
GET/POST /api/admin/workspace-mutations/:userId  Inspect / resolve a workspace mutation fence
```

### Storage, Media & Uploads
```text
POST   /api/upload-url                           Create workspace_upload_intents row + HMAC-signed /api/uploads/:token (or S3 presigned URL)
PUT    /api/uploads/:token                       Validate HMAC + intent + Content-Type + streaming byte cap → local atomic write or S3 proxy
GET/HEAD /api/media/[...key]                     Traversal-safe Range (206) streaming proxy; HMAC required for private prefixes
GET    /api/dev-asset/[...key]                   Local dev static fixture helper
```

### Listings, Photos, Imports & Videos
```text
GET/POST /api/listings/:id/photos                List/persist listing photos
PATCH/DELETE /api/listings/:id/photos/:photoId   Update caption/visibility/tag/revert or delete photo
POST   /api/listings/:id/photos/:photoId/touchup Local Sharp auto_enhance ($0) or optional AI touch-up
POST   /api/listings/:id/photos/classify         Enqueue photo classification (skips cleanly if no vision LLM)
PATCH  /api/listings/:id/photos/reorder          Update photo display order
POST   /api/listings/:id/photos/attach-import    Attach scraped photos to a listing
POST   /api/listings/:id/video                   Enqueue media:video.render
POST   /api/listings/:id/video/preview           Satori overlay + closing card preview
POST   /api/listings/:id/flyer                   Generate printable PNG flyer with QR code
POST   /api/listings/:id/first-touch             Mark lead first-touch
POST   /api/listings/:id/track                   Record public listing view/engagement event
GET    /api/listings/:id/slots                   Public open viewing slots (DST-safe)
POST   /api/listings/:id/viewings                Public viewing booking hold (EXCLUDE-protected); creates a lead + buyer `/vi/:token` status link
POST   /api/listings/:id/viewing-request         Public fallback viewing-time request when no open slots exist
POST   /api/listings/import-from-url             Enqueue imports:import.scrape-url (Rung-0 HTTP + JSON-LD + portal parsers)
GET    /api/listings/import-from-url/:id/status  Poll URL import status
GET    /api/listings/import-from-url/:id/photos  Inspect imported candidate photos
POST   /api/listings/import-text                Parse pasted listing text into a draft (no scraping)
POST   /api/listings/import-from-image           Extract listing draft from uploaded image
POST   /api/listings/import-from-profile         Enqueue bulk agent profile import batch
GET    /api/listings/import-from-profile/:id     Poll bulk import batch progress
POST   /api/videos                               Create a listing video
GET    /api/videos/:id                           Inspect a video
GET    /api/marketing/asset                      Serve/generate marketing poster asset
GET    /api/marketing/photo                      Marketing photo helper
POST   /api/voice-sample/upload-url              Signed upload URL for voice sample
POST   /api/voice-sample/process                 Process voice sample via OpenAI-compat STT
```

### Messaging, Inbox, Calendar & Public Feeds
```text
POST   /api/listing-chat                         Public buyer web chat turn (AI or honest no-model fallback)
GET    /api/listing-chat/:sessionId              Live buyer web chat history / polling stream
POST   /api/listing-chat/contact                 Capture buyer contact details from web chat
POST   /api/inbox/reply                          Unified agent reply (Web Chat, Telegram, WhatsApp)
GET    /api/whatsapp/status                      WhatsApp transport status & QR state
POST   /api/whatsapp/connect                     Initiate WhatsApp connection (Meta Cloud / Evolution)
POST   /api/whatsapp/disconnect                  Disconnect active WhatsApp session
POST   /api/whatsapp/send                        Outbound WhatsApp message enqueue
GET    /api/whatsapp/media/:id                   Authenticated proxy for WhatsApp media attachments
GET/POST /api/whatsapp/webhook                   Meta WhatsApp Cloud API verification + HMAC webhook
POST   /api/whatsapp/evolution/webhook           Evolution API sidecar webhook receiver
POST   /api/telegram/webhook                     Telegram Bot webhook receiver (optional; polling is default)
POST   /api/viewings/:id                         Viewing lifecycle (approve, decline, cancel, reschedule)
POST   /api/viewings/:id/outcome                 Record viewing outcome
PATCH  /api/calendar/google                      Update Google Calendar connection settings
GET    /api/calendar/google/start                Start Google Calendar OAuth flow
GET    /api/calendar/google/callback             Google Calendar OAuth callback
GET    /api/public/calendar/:token               Live .ics calendar feed
GET    /api/public/listings                      Filterable read-only public property catalog JSON (toggleable via PUBLIC_AI_DISCOVERY_ENABLED)
GET    /api/public/listings/:id                  Single active public listing JSON (or text/markdown via Accept header)
GET    /api/public/listings/:id/markdown         LLM-friendly Markdown fact sheet for an active public listing
GET    /api/public/listings/:id/cover            WebP cover thumbnail via Sharp
GET    /api/public/listings/:id/photos/:photoId  Public listing photo redirect/stream
GET    /api/public/agents                        Published agent profiles JSON directory
GET    /api/public/openapi.json                  OpenAPI 3.1.0 specification for public catalog, feeds & MCP
GET/POST /api/mcp                                Public read-only Streamable HTTP MCP server (search_listings, get_listing, list_agents, get_viewing_slots)
GET    /api/public/videos/:slug                  Public video share metadata (?locale= for the title, English by default)
POST   /api/public/videos/:slug/events           Public video play/share telemetry
POST   /api/public/viewings/:token               Buyer self-service viewing confirmation/cancel
POST   /api/geo/geocode                          Forward/reverse geocoding proxy
GET    /api/search                               Dashboard global search
POST   /api/ops-assistant/chat                   Optional in-app ops assistant
POST   /api/ops-assistant/feedback               Ops assistant thumbs up/down feedback
GET    /feed/:slug/:file                         Syndication XML/JSON listing feeds
GET    /feed.xml                                 Instance-wide RSS 2.0 feed of active public listings
GET    /feed.json                                Instance-wide JSON Feed 1.1 of active public listings
GET    /llms.txt                                 Dynamic AI orientation index (agents, listings, feeds, MCP)
GET    /llms-full.txt                            Dynamic full Markdown listing corpus for LLMs
GET    /indexnow-key.txt                         IndexNow key verification file (when INDEXNOW_KEY is configured)
GET    /.well-known/mcp.json                     MCP server discovery card
GET    /.well-known/agent-card.json              A2A (Agent2Agent) brokerage discovery card
```

## Consolidated Worker (`apps/worker/src/`)

`apps/worker/src/queues.ts` defines the **3 BullMQ queues** and job routers:

| Queue | Default Concurrency | Env Override | Job Names |
| --- | --- | --- | --- |
| `media` | `1` | `MEDIA_CONCURRENCY` | `video.render`, `video.terminal-settlement`, `photo.classify`, `photo.touchup`, `marketing.poster`, `voice.sample` |
| `imports` | `2` | `IMPORTS_CONCURRENCY` | `import.scrape-url`, `import.download-photos`, `import.expand-batch`, `import.text-parse`, `import.enrich`, `sweep.stale-imports` |
| `notifications` | `4` | `NOTIFICATIONS_CONCURRENCY` | `email.viewing-request`, `email.assistant-support`, `viewing.reminder`, `viewing.notification`, `calendar.event-sync`, `messaging.outbound`, `messaging.thread-resume`, `messaging.deferred-escalation`, plus periodic sweeps (`owner-report`, `wa-health-alarm`, `lead-dormancy`, `lead-claim`, `daily-briefing`, `weekly-digest`, `escalation-reping`, `viewing-expiry`, `viewing-outcome`, `calendar-sync`, `web-chat-purge`, `marketing-reminder`, `data-cleanup`, `retention`, `ops-alert`) |

`apps/worker/src/scheduler.ts` registers recurring jobs on a single scheduler,
`outbox-publisher.ts` drains the transactional `job_outbox` table, and
`apps/worker/src/messaging/runtime.ts` boots the embedded messaging engine
whenever Telegram or WhatsApp is configured.

`photo-location-cleanup.ts` runs once after the first start of 1.5 and removes GPS
data from stored photos; the marker is `system.photo_location_cleanup` in
`instance_settings`.
