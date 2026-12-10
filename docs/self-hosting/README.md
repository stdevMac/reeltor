# Self-Hosting Realtor

This is the operator manual for deploying and running your own **Realtor**
instance. Realtor boots with **zero third-party accounts** on a single 2 GB VPS
(~500 MB idle RAM) using Docker Compose and Caddy, or on managed platforms like
Render, Railway, Coolify, and Dokploy.

## Which Guide Do I Need?

| I want to… | Read |
| --- | --- |
| Install Realtor on a VPS or try it locally with `--demo` | [install.md](install.md) |
| Look up every environment variable and runtime setting | [configuration.md](configuration.md) |
| Create admins, manage invites, reset passwords, or lock settings | [admin.md](admin.md) |
| Configure local disk storage or S3 / R2 / MinIO / B2 | [storage.md](storage.md) |
| Send emails (viewing invites with `.ics`, magic links, alerts) | [email.md](email.md) |
| Connect Ollama, Gemini free tier, Groq, OpenRouter, or OpenAI | [ai.md](ai.md) |
| Tune FFmpeg Ken-Burns videos, photo auto-enhance, Veo/fal, or TTS | [media.md](media.md) |
| Set up Web Chat, Telegram Bot, Meta WhatsApp Cloud API, or Evolution QR | [messaging.md](messaging.md) |
| Schedule automated backups and run a restore drill | [backups.md](backups.md) |
| Upgrade to a new release or roll back safely | [upgrades.md](upgrades.md) |
| Run behind Caddy, Cloudflare, Nginx, or a cloud load balancer | [reverse-proxies.md](reverse-proxies.md) |
| Harden the server before real buyers and agents use it | [security.md](security.md) |
| Deploy to Render, Railway, Coolify, Dokploy, or Cloud-Init VPS | [platforms.md](platforms.md) |
| Diagnose healthcheck failures, uploads, video renders, or webhooks | [troubleshooting.md](troubleshooting.md) |

## Recommended Go-Live Path

1. [Install](install.md): Point DNS, open ports `80`/`443`, run `install.sh`,
   and complete the browser `/setup` wizard.
2. [Security](security.md): Review `REGISTRATION_MODE`, reverse-proxy headers,
   and firewall rules.
3. [Email](email.md) and [Storage](storage.md): Keep local storage on a single
   VPS or attach S3/R2; configure SMTP or Resend for viewing `.ics` invites.
4. [AI](ai.md) and [Messaging](messaging.md): Optionally paste a free Ollama,
   Gemini, or Groq key and a Telegram Bot token in **Settings → Integrations &
   Keys** and click **Test Connection**.
5. [Backups](backups.md): Enable `--profile backup`, sync off-site with
   `rclone`, and run one restore drill.

## Stack Topology

```text
Internet ─▶ Caddy 2 (:80/:443, Auto-HTTPS)
              └─▶ reeltor-web (Next.js 15 :3000)
                    ├──▶ PostgreSQL 16 (internal network)
                    ├──▶ Redis 7 (internal network)
                    └──▶ Shared storage (/data/storage or S3/MinIO)
                          ▲
                    reeltor-worker (3 queues: media, imports, notifications + messaging)
```

Only Caddy is exposed to the public internet. PostgreSQL and Redis sit on an
internal Docker network with no published host ports.
