# 1-Click PaaS & Cloud Templates

Realtor ships ready-to-deploy templates for managed PaaS and self-hosted
control planes, with no paid integrations required (Render and
Railway need an S3-compatible bucket, because their services cannot share a disk):

| Platform | Template | Storage | Ingress / TLS |
|---|---|---|---|
| **Render** | [`/render.yaml`](../../render.yaml) | Your S3-compatible bucket + `S3_PROXY_UPLOADS=true` | Render managed HTTPS |
| **Railway** | [`railway/`](railway/) | Railway Bucket + `S3_PROXY_UPLOADS=true` | Railway managed HTTPS |
| **Coolify** | [`coolify/docker-compose.yml`](coolify/docker-compose.yml) | Shared Docker volume `/data/storage` | Coolify Traefik / Caddy |
| **Dokploy** | [`dokploy/docker-compose.yml`](dokploy/docker-compose.yml) | Shared Docker volume `/data/storage` | Dokploy Traefik |
| **VPS (`cloud-init`)** | [`cloud-init/user-data.yaml`](cloud-init/user-data.yaml) | Shared Docker volume `/data/storage` | Bundled Caddy 2 auto-HTTPS |

Every template boots with:
- `$0` local FFmpeg Ken-Burns video engine (`VIDEO_ENGINE=slideshow`)
- `$0` local Sharp photo auto-enhance
- `$0` 2-way built-in Web Chat
- Browser **First-Run Setup Wizard (`/setup`)** and encrypted **Integrations Hub (`/app/settings/integrations`)** for optional AI, Email, S3, Telegram, and WhatsApp keys.
