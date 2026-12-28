# Third-Party Licences

Realtor itself is licensed under the **Apache License, Version 2.0**
([`LICENSE`](../../LICENSE)). Required attributions and source pointers are
maintained in [`NOTICE`](../../NOTICE), and full reference copies of
LGPL-3.0 and GPL-3.0 are stored in [`LICENSES/`](../../LICENSES/).

Run `bash scripts/licenses/check.sh` to verify compliance against
`pnpm-lock.yaml`, `NOTICE`, bundled fonts, and music assets. Run
`node scripts/licenses/pnpm-licenses.mjs report` after `pnpm install` to print
the complete per-version dependency table.

---

## Core Production Dependencies

| Component | Workspace(s) | Licence | Role |
| --- | --- | --- | --- |
| `next` (Next.js 15), `react`, `react-dom` | `apps/web` | MIT | Web framework and App Router UI |
| `next-auth`, `@auth/drizzle-adapter` | `apps/web` | ISC | Credentials, Google OAuth, and magic-link auth |
| `next-intl` | `apps/web` | MIT | Internationalisation (`en`, `es-AR`, `pt-BR`) |
| `drizzle-orm`, `postgres` | `packages/db`, `apps/*` | Apache-2.0 / MIT | PostgreSQL schema, queries, and SQL migrations |
| `bullmq`, `ioredis` | `apps/web`, `apps/worker` | MIT | 3-queue Redis job processing and pub/sub |
| `zod` | all | MIT | Runtime validation for API payloads and env vars |
| `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@smithy/*` | `packages/storage-notify`, `packages/db` | Apache-2.0 | Optional S3-compatible object storage (MinIO, R2, B2, S3) |
| `nodemailer` | `packages/storage-notify` | MIT-0 / MIT | SMTP email delivery (including `.ics` viewing invites) |
| `resend` | `packages/storage-notify`, `apps/web` | MIT | Optional Resend API email delivery |
| `altcha-lib` | `apps/web` | MIT | Self-hosted SHA-256 proof-of-work spam challenge |
| `sharp` | `packages/media`, `apps/web` | Apache-2.0 | Local photo auto-enhance, Ken-Burns prep, and WebP thumbnails |
| `fluent-ffmpeg` | `packages/media` | MIT | Subprocess wrapper invoking OS `/usr/bin/ffmpeg` |
| `satori` | `packages/media` | **MPL-2.0** | SVG/PNG overlay and social poster rendering |
| `qrcode` | `apps/web`, `packages/media` | MIT | QR code generation for closing cards and flyers |
| `luxon` | `packages/scheduling` | MIT | DST-safe viewing slot math |
| `leaflet` | `apps/web` | BSD-2-Clause | Public listing maps and location picker |
| `libphonenumber-js` | `apps/web` | MIT | Finds phone numbers in web chat messages (server only) |
| `framer-motion`, `@dnd-kit/*`, `@phosphor-icons/react`, `geist` | `apps/web` | MIT | UI motion, drag-and-drop photo ordering, icons, and web font |
| `pino`, `tsx`, `undici` | `apps/worker`, `packages/*` | MIT | Structured logging, TypeScript runtime, HTTP client |
| `@sentry/nextjs`, `@sentry/node` | `apps/web`, `apps/worker` | MIT | Optional error tracking (no-ops when DSN unset) |

---

## Reviewed Non-Permissive Production Dependencies

Tracked and enforced by [`scripts/licenses/pnpm-overrides.tsv`](../../scripts/licenses/pnpm-overrides.tsv):

| Package(s) | Licence | Usage & Compliance Basis |
| --- | --- | --- |
| `satori` | `MPL-2.0` | File-level reciprocal licence; used unmodified for overlay and poster SVG rendering. Source pointer in `NOTICE`. |
| `@img/sharp-libvips-*` | `LGPL-3.0-or-later` | Prebuilt unmodified `libvips` shared libraries loaded dynamically by `sharp` (Apache-2.0), as LGPL-3.0 allows. Attribution, substitution instructions, and source links in `NOTICE`; full text in `LICENSES/LGPL-3.0.txt`. |
| `@img/sharp-win32-*`, `@img/sharp-wasm32` | `Apache-2.0 AND LGPL-3.0-or-later [AND MIT]` | Same unmodified `libvips` for Windows/WASM targets. |
| `caniuse-lite` | `CC-BY-4.0` | Browser compatibility dataset used at build time by `browserslist`. Attribution to Alexis Deveria in `NOTICE`. |
| `@sentry/cli*`, `sentry` | `FSL-1.1-MIT` / `FSL-1.1-Apache-2.0` | Optional build-time source-map upload CLI pulled in by `@sentry/nextjs`; never imported at runtime. FSL-1.1 permits this use and converts to MIT/Apache-2.0 two years after release. |

Zero GPL-3.0 or AGPL-3.0 npm packages are permitted in production dependencies.
`ffmpeg-static`, `@ffmpeg-installer/*`, `@ffprobe-installer/*`,
`@kapso/whatsapp-cloud-api`, and `stripe` are banned by
`scripts/licenses/check.sh`.

---

## Bundled Fonts (`packages/media/fonts/`)

All bundled TrueType fonts are licensed under the **SIL Open Font License,
Version 1.1** (`OFL-1.1`):

| Family | Files | Upstream | Licence File |
| --- | --- | --- | --- |
| Inter | `Inter-Regular.ttf`, `Inter-Bold.ttf` | https://github.com/rsms/inter | `packages/media/fonts/OFL.txt` |
| Prata | `Prata-Regular.ttf` | https://github.com/google/fonts/tree/main/ofl/prata | `packages/media/fonts/OFL-Prata.txt` |
| Barlow Condensed | `BarlowCondensed-Regular.ttf`, `BarlowCondensed-Bold.ttf` | https://github.com/google/fonts/tree/main/ofl/barlowcondensed | `packages/media/fonts/OFL-BarlowCondensed.txt` |
| Archivo Black | `ArchivoBlack-Regular.ttf` | https://github.com/google/fonts/tree/main/ofl/archivoblack | `packages/media/fonts/OFL-ArchivoBlack.txt` |

---

## Bundled Audio (`packages/media/assets/music/`)

The four loopable background music beds (`calm-01.mp3`, `elegant-01.mp3`,
`modern-01.mp3`, `upbeat-01.mp3`) are original procedural harmonic tracks
synthesised for Realtor and dedicated to the public domain under **CC0-1.0**.
See [`packages/media/assets/music/LICENSES.md`](../../packages/media/assets/music/LICENSES.md).

---

## Container Base Images & OS Packages

| Image | Base | Notable OS Packages | Licence Notes |
| --- | --- | --- | --- |
| `reeltor-web` | `node:22-alpine` | Alpine musl base, `ca-certificates` | Standard Alpine OS packages (no GPL app code linked). |
| `reeltor-worker` | `node:22-alpine` | `ffmpeg`, `ca-certificates`, `freetype`, `harfbuzz`, `font-dejavu` / `font-noto` | Alpine's `ffmpeg` package includes **GPL-3.0-or-later** components (`LICENSES/GPL-3.0.txt`). Realtor invokes `/usr/bin/ffmpeg` strictly as a distinct OS binary over a process boundary (`execFile`); no `libav*` library is linked into Realtor's Node.js code. Source is distributed by Alpine Linux (`aports/community/ffmpeg`). |
| `postgres` | `postgres:16-alpine` | PostgreSQL 16 + `btree_gist` + `pg_trgm` | PostgreSQL License (permissive). |
| `redis` | `redis:7-alpine` | Redis 7 | Upstream image terms; runs as an unmodified upstream container. |
| `caddy` | `caddy:2-alpine` | Caddy 2 | Apache-2.0. |
