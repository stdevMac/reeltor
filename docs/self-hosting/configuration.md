# Configuration Reference

Realtor resolves settings in a strict precedence chain implemented in
`packages/db/src/settings-store.ts`:

```text
instance_settings (PostgreSQL, AES-256-GCM)  ──▶  process.env (.env)  ──▶  safe default
```

- Editing a setting in **Settings → Integrations & Keys** encrypts secret values
  with AES-256-GCM, writes to `instance_settings`, and publishes an invalidation
  message on Redis channel `reeltor:settings:invalidated` so both `reeltor-web`
  and `reeltor-worker` pick up the change immediately—no container restart.
- Set **`SETTINGS_LOCK_ENV=true`** for GitOps / immutable-env deployments. When
  locked, UI edits return `403` and only `process.env` + defaults are read.
- Inspect effective non-secret runtime values anytime at `GET /api/instance`.

> **Docker `env_file` pitfall:** A bare `KEY=` line sets `KEY` to the empty
> string `""`, not unset. Remove unused optional lines or leave them commented
> out so defaults apply cleanly.

---

## 1. Required Bootstrap Variables (Only 3 Needed to Boot)

| Variable | Description | Example / Default |
| --- | --- | --- |
| `DATABASE_URL` | PostgreSQL 16 connection string | `postgres://reeltor:<pass>@postgres:5432/reeltor` |
| `REDIS_URL` | Authenticated Redis 7 URL (prod requires password or `rediss://` for non-localhost) | `redis://:<pass>@redis:6379` |
| `AUTH_SECRET` | Session signing secret (≥ 32 chars) and HKDF fallback for encrypting `instance_settings` | `openssl rand -base64 48` |

Recommended alongside bootstrap in production:

| Variable | Description | Default |
| --- | --- | --- |
| `APP_URL` | Public origin URL (no trailing slash) | `http://localhost:3000` (must be public `https://` in prod) |
| `MARKETING_RETENTION_HMAC_KEY` | Dedicated ≥ 32-char HMAC key for retention receipts (keep stable if rotating `AUTH_SECRET`) | — |
| `APP_ENCRYPTION_KEY` | Explicit 32-byte base64 or 64-hex AES-256-GCM key for `instance_settings` | Derived via HKDF-SHA256 from `AUTH_SECRET` |
| `APP_ENCRYPTION_KEY_PREVIOUS` | Prior encryption key kept temporarily during key rotation | Unset |
| `MARKETING_RETENTION_HMAC_OLD_KEYS` | Comma-separated previous retention keys kept during key rotation | Unset |
| `REDIS_ALLOW_PASSWORDLESS` | Set `true` to accept a passwordless `redis://` host in production. Only for Redis that nothing outside a private network can reach (e.g. Render Key Value) | `false` |

---

## 2. Branding & Instance Identity (Runtime — Zero Rebuild)

| Variable | Description | Default |
| --- | --- | --- |
| `PRODUCT_NAME` | Displayed product/brokerage name (`{brand}` in UI & emails) | `Realtor` |
| `COMPANY_NAME` | Operating organisation name | `PRODUCT_NAME` |
| `LEGAL_ENTITY` | Legal entity name in footers/terms | `COMPANY_NAME` |
| `LOGO_URL` | `https://` or root-relative URL to custom logo | Bundled emblem |
| `BRAND_COLOR` | Optional primary accent hex color | Built-in palette |
| `SUPPORT_EMAIL` | Public support email | Unset |
| `SECURITY_EMAIL` | Security contact email | `SUPPORT_EMAIL` |
| `LEGAL_TERMS_URL` | Optional external Terms of Service URL | Built-in `/terms` |
| `LEGAL_PRIVACY_URL` | Optional external Privacy Policy URL | Built-in `/privacy` |
| `BUSINESS_POSTAL_ADDRESS` | Postal address printed in promotional emails; those emails are not sent while it is unset | Unset |
| `GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION`, `INDEXNOW_KEY` | Optional search engine verification and IndexNow key | Unset |
| `AI_CRAWLERS_POLICY` | AI crawler rules in `robots.txt`: `allow`, `search-only`, or `block` | `allow` |
| `PUBLIC_AI_DISCOVERY_ENABLED` | Serve `/llms.txt` and `/llms-full.txt` | `true` |
| `PRIMARY_AGENT` | Agent slug pinned to `/` when multiple agents are published | Auto-detect |
| `COMMERCIAL_BANNER_URL` | Env-only optional URL for a compact top CTA banner on hosted public demo instances (auto-prefixes `/es` and `/pt` for `es-AR`/`pt-BR`, or substitutes `{locale}`; not exposed in Admin UI) | Unset (disabled) |

---

## 3. Authentication, Registration & Captcha

| Variable | Description | Default |
| --- | --- | --- |
| `REGISTRATION_MODE` | `invite` (invite codes only), `open` (self-signup), or `closed` (admin creates users) | `invite` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Optional idempotent boot hook to create the first admin when 0 users exist | Unset |
| `ADMIN_EMAILS` | Optional comma-separated extra admin emails (in addition to `users.role='admin'`) | Unset |
| `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` | Optional Google OAuth 2.0 credentials | Unset (disabled) |
| `CAPTCHA_PROVIDER` | `none`, `altcha` (self-hosted SHA-256 PoW), or `turnstile` | `none` |
| `ALTCHA_HMAC_KEY` | HMAC secret for ALTCHA challenges | Derived / auto |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile keys (both required when `CAPTCHA_PROVIDER=turnstile`) | Unset |
| `SETTINGS_LOCK_ENV` | Set `true` to disable DB UI overrides (GitOps mode) | `false` |

---

## 4. Storage (`docs/self-hosting/storage.md`)

| Variable | Description | Default |
| --- | --- | --- |
| `STORAGE_DRIVER` | `local` or `s3` | `local` |
| `STORAGE_DIR` | Shared folder for `local` storage; set the same path for web and worker | `/data/storage` in Docker, a folder in the checkout otherwise |
| `STORAGE_SIGNING_SECRET` | HMAC key for `/api/uploads/[token]` and private `/api/media/*` URLs | Derived from `AUTH_SECRET` |
| `S3_ENDPOINT` (`R2_ENDPOINT`) | S3-compatible endpoint URL | Unset |
| `S3_BUCKET` (`R2_BUCKET`) | Bucket name | Unset |
| `S3_REGION` | Bucket region | `auto` |
| `S3_ACCESS_KEY_ID` (`R2_ACCESS_KEY_ID`) | Access key ID (secret) | Unset |
| `S3_SECRET_ACCESS_KEY` (`R2_SECRET_ACCESS_KEY`) | Secret access key (secret) | Unset |
| `S3_PUBLIC_BASE_URL` (`R2_PUBLIC_BASE_URL`) | Optional public CDN/R2 base URL | Unset (serves via `/api/media/*`) |
| `S3_FORCE_PATH_STYLE` | Set `true` for MinIO / Garage | `false` |
| `S3_PROXY_UPLOADS` | Stream browser uploads through `/api/uploads/[token]` to S3 (auto-true for internal endpoints) | `false` |

---

## 5. Email (`docs/self-hosting/email.md`)

| Variable | Description | Default |
| --- | --- | --- |
| `EMAIL_PROVIDER` | `log`, `smtp`, or `resend` | `log` (auto-detects `smtp`/`resend` if configured) |
| `EMAIL_FROM` (`RESEND_FROM`) | Sender identity (e.g. `Brokerage <no-reply@example.com>`) | `Realtor <noreply@localhost>` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` | SMTP server credentials | Port `587`, `SMTP_SECURE=false` |
| `RESEND_API_KEY` | Optional Resend API key | Unset |

---

## 6. AI, Media, TTS & Scrapers (`ai.md`, `media.md`)

| Variable | Description | Default |
| --- | --- | --- |
| `LLM_BASE_URL` | OpenAI-compatible chat completions base URL (Ollama, Gemini, Groq, OpenRouter, OpenAI) | `https://api.openai.com/v1` for standard `LLM_API_KEY` (`https://openrouter.ai/api/v1` for `sk-or-*` keys or `OPENROUTER_API_KEY`) |
| `LLM_API_KEY` (`OPENROUTER_API_KEY`) | API key (not needed for local Ollama/vLLM) | Unset (no-model fallback) |
| `LLM_MODEL` (`OPENROUTER_CHAT_MODEL`) | Primary chat model ID | Provider-specific |
| `LLM_VISION_MODEL`, `LLM_IMAGE_MODEL` | Optional per-role vision classification / AI photo touch-up model IDs | Unset |
| `LLM_JSON_MODE` | `auto`, `json_schema`, `json_object`, or `none` | `auto` |
| `STT_BASE_URL`, `STT_API_KEY`, `STT_MODEL` | OpenAI `/v1/audio/transcriptions` endpoint (Speaches, Groq Whisper, OpenAI) | Unset |
| `VIDEO_ENGINE` | `slideshow` ($0 Ken-Burns), `openrouter`, `fal`, or `google_veo` | `slideshow` |
| `KEN_BURNS_CLIP_SECONDS` | Per-photo clip duration (`2`–`10`s) | `5` |
| `OPENROUTER_VIDEO_MODEL` | Guardrail-enforced: `google/veo-3.1-fast` or `google/veo-3.1-lite` | `google/veo-3.1-fast` |
| `GOOGLE_AI_API_KEY`, `VEO_MODEL`, `VEO_DURATION_SECONDS` | Direct Google Veo key (also accepts `VEO_API_KEY` / `GEMINI_API_KEY`) + guardrail-enforced fast/lite preview & `4`/`6`/`8`s duration | Unset / `6` |
| `FAL_API_KEY`, `FAL_VIDEO_MODEL` | Optional fal.ai image-to-video key (also accepts `FAL_KEY`) and model | Unset |
| `TTS_PROVIDER` | `none`, `openai` (Kokoro-FastAPI, Piper, OpenAI), or `elevenlabs` | `none` |
| `TTS_BASE_URL`, `TTS_API_KEY`, `TTS_MODEL`, `TTS_VOICE` | OpenAI-compatible speech endpoint | `https://api.openai.com/v1`, `tts-1`, `alloy` |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID[_EN\|_ES\|_PT]` | Optional ElevenLabs TTS | Unset |
| `PIPELINE_MUSIC_DIR` | Optional operator directory with custom `<track-id>.mp3` files (in Docker, mount it and set the variable through a Compose override file) | Bundled CC0 tracks |
| `FIRECRAWL_API_KEY`, `SCRAPINGBEE_API_KEY` | Optional WAF unlocker fallback for strict portals | Unset (Rung-0 HTTP + JSON-LD + paste-text) |

---

## 7. Messaging, Worker Concurrency & Soft Quotas

| Variable | Description | Default |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_MODE`, `TELEGRAM_WEBHOOK_SECRET` | Telegram Bot (`polling` or `webhook`) | Unset / `polling` |
| `WA_BUYER_DAILY_CAP`, `WA_VOICE_REPLY_DAILY_CAP`, `OWNER_REPORT_RUN_BUDGET_USD` | Daily AI replies per buyer, daily AI voice replies, and maximum LLM spend per owner-report run | `40` / built-in limits |
| `ENABLE_VOICE_TONE` | `1` lets agents teach the AI their tone from a voice sample (needs an STT provider) | Unset |
| `WA_TRANSPORT` | `disabled`, `meta-cloud`, or `evolution` | `disabled` |
| `WA_META_ACCESS_TOKEN`, `WA_META_PHONE_NUMBER_ID`, `WA_META_VERIFY_TOKEN`, `WA_META_APP_SECRET`, `WA_META_DISPLAY_PHONE_NUMBER` | Official Meta WhatsApp Cloud API credentials & optional display phone number for deep links | Unset |
| `WA_REENGAGE_TEMPLATE_NAME`, `WA_REENGAGE_TEMPLATE_LANG`, `WA_ESCALATION_TEMPLATE_NAME`, `WA_ESCALATION_TEMPLATE_LANG` | Approved Meta message templates used outside the 24-hour window to re-engage buyers and to alert the agent | Unset (language `en`) |
| `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE_NAME` | Optional Evolution API QR sidecar (`--profile whatsapp-qr`; also accepts `EVOLUTION_INSTANCE_PREFIX`) | Unset |
| `MEDIA_CONCURRENCY`, `IMPORTS_CONCURRENCY`, `NOTIFICATIONS_CONCURRENCY`, `SCRAPE_CONCURRENCY` | Per-queue BullMQ worker & scraper concurrency | `1`, `2`, `4`, `2` |
| `DISK_MIN_FREE_BYTES` | Minimum free disk space required before starting FFmpeg/media render jobs | `536870912` (512 MiB) |
| `MAX_TEAM_MEMBERS`, `MAX_ACTIVE_LISTINGS`, `MAX_IMPORTS_PER_MONTH` | Optional brokerage soft caps | Unlimited |
| `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET` | Optional 2-way Google Calendar OAuth | Unset (`.ics` feed always active) |
| `GEOCODER_BASE_URL`, `GEOCODER_REVERSE_URL`, `GEOCODER_EMAIL`, `GEOCODER_API_KEY`, `GEOCODER_USER_AGENT` | Optional custom geocoder | Default public Nominatim |
| `SENTRY_DSN_WEB`, `SENTRY_DSN_WORKER` | Optional Sentry error tracking | Unset (no-op) |
