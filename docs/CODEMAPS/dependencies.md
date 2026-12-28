<!-- Updated: 2026-12-27 | Token estimate: ~1000 | Zero-account OSS dependencies -->

# Dependencies

## Required Infrastructure (Minimum Boot: 0 External Accounts)

| Service | Purpose | Bootstrap Env Var |
| --- | --- | --- |
| **PostgreSQL 16** | Primary datastore (`btree_gist` + `pg_trgm` extensions) | `DATABASE_URL` |
| **Redis 7** | 3 BullMQ queues, rate limits, `reeltor:settings:invalidated` pub/sub | `REDIS_URL` (password or `rediss://` in production, or `REDIS_ALLOW_PASSWORDLESS=true` on a private network) |
| **Auth / Crypto** | Session signing + HKDF fallback key for `instance_settings` | `AUTH_SECRET` (≥ 32 chars) |

## Optional Integrations (Configurable via `.env` or Settings UI)

| Area | Built-In $0 Default | Optional Providers | Key Env / Setting Vars |
| --- | --- | --- | --- |
| **Storage** | Local disk (`/data/storage`) + same-origin proxy | MinIO, Garage, Cloudflare R2, Backblaze B2, AWS S3, Hetzner | `STORAGE_DRIVER`, `STORAGE_DIR`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_BASE_URL`, `S3_FORCE_PATH_STYLE`, `S3_PROXY_UPLOADS` (`R2_*` aliases supported) |
| **Email** | `log` (structured stdout) | Any SMTP (`nodemailer`), Resend API | `EMAIL_PROVIDER`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`, `RESEND_API_KEY` |
| **LLM & STT** | Honest no-model fallback | Ollama, vLLM, LiteLLM, Gemini AI Studio, Groq, OpenRouter, OpenAI; Speaches / Groq Whisper | `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_VISION_MODEL`, `LLM_IMAGE_MODEL`, `LLM_JSON_MODE`, `STT_BASE_URL`, `STT_API_KEY`, `STT_MODEL` |
| **Video Engine** | `slideshow` (local FFmpeg Ken-Burns + Satori + CC0 music) | OpenRouter Veo Fast/Lite, fal.ai Wan/Kling, Google Veo | `VIDEO_ENGINE`, `KEN_BURNS_CLIP_SECONDS`, `OPENROUTER_VIDEO_MODEL`, `VEO_MODEL`, `VEO_DURATION_SECONDS`, `FAL_KEY`, `FAL_VIDEO_MODEL` |
| **Voiceover / TTS** | `none` (music-only) | Local Kokoro-FastAPI / Piper (`--profile local-tts`), OpenAI TTS, ElevenLabs | `TTS_PROVIDER`, `TTS_BASE_URL`, `TTS_API_KEY`, `TTS_MODEL`, `TTS_VOICE`, `ELEVENLABS_API_KEY` |
| **Messaging** | Built-in 2-way Web Chat | Telegram Bot (free polling/webhook), Meta WhatsApp Cloud API, Evolution API QR (`--profile whatsapp-qr`) | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_MODE`, `TELEGRAM_WEBHOOK_SECRET`, `WA_TRANSPORT`, `WA_META_*`, `EVOLUTION_*` |
| **Auth & Spam** | `scrypt` credentials + honeypot + rate limits | Google OAuth, Email Magic Links, ALTCHA (self-hosted), Turnstile | `REGISTRATION_MODE`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `CAPTCHA_PROVIDER`, `ALTCHA_HMAC_KEY`, `TURNSTILE_*` |
| **Calendar & Geo** | Live `.ics` feed + default geocoder | Google Calendar 2-way OAuth, custom Nominatim/geocoder | `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET`, `GEOCODER_*` |
| **Observability** | Structured JSON logs (`pino`) | Optional Sentry (no-ops when unset) | `SENTRY_DSN_WEB`, `SENTRY_DSN_WORKER` |

## Shared Workspace Packages

| Package | Depends On (internal) | Key External Production Deps |
| --- | --- | --- |
| `@reeltor/db` | — | `drizzle-orm`, `postgres`, `@aws-sdk/client-s3`, `dotenv`, `tsx` |
| `@reeltor/storage-notify` | — | `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@smithy/node-http-handler`, `nodemailer`, `resend`, `undici`, `zod` |
| `@reeltor/media` | `db`, `storage-notify` | `sharp`, `satori` (MPL-2.0), `fluent-ffmpeg`, `qrcode`, `undici`, `zod` |
| `@reeltor/scrapers` | — | `undici`, `zod` |
| `@reeltor/messaging` | — | zero external runtime deps |
| `@reeltor/conversation` | `listings` | `zod` |
| `@reeltor/agent` | `conversation`, `db`, `i18n` | `zod` |
| `@reeltor/listings` | `db`, `i18n` | `drizzle-orm`, `zod` |
| `@reeltor/scheduling` | `db` | `drizzle-orm`, `luxon`, `zod` |
| `@reeltor/i18n` | — | zero external runtime deps |

## Licensing & Banned Dependencies

Enforced by `bash scripts/licenses/check.sh` and `scripts/licenses/pnpm-licenses.mjs`:

- **Zero GPL / AGPL / SSPL / BUSL npm packages** in production dependencies.
- **Explicitly banned**: `ffmpeg-static`, `@ffmpeg-installer/*`,
  `@ffprobe-installer/*`, `@kapso/whatsapp-cloud-api`, `stripe`.
- **Reviewed non-permissive production deps**: `satori` (`MPL-2.0`),
  `@img/sharp-libvips-*` (`LGPL-3.0-or-later`), `caniuse-lite` (`CC-BY-4.0`),
  `@sentry/cli*` (`FSL-1.1`). See `docs/licensing/THIRD_PARTY_LICENSES.md` and
  `NOTICE`.
- **Container runtime**: `reeltor-web` and `reeltor-worker` run on
  `node:26-alpine`. `reeltor-worker` installs Alpine's `/usr/bin/ffmpeg` OS
  binary invoked strictly over a process boundary (`execFile`).

## Patched dependencies

- `patches/next@15.5.31.patch` backports two fixes into the React bundled with
  Next 15. When bumping Next, keep each one until its test passes without it.
  - [facebook/react#36134](https://github.com/facebook/react/pull/36134): saving
    Settings or changing a page's query string could hang or go blank
    (`apps/web/tests/server-form-actions.test.ts`).
  - `popHydrationStateOnInterruptedWork` from React's main branch: a page that
    arrived in parts was sometimes discarded and rendered again, with error #418
    (`apps/web/tests/late-content-hydration.test.ts`).
