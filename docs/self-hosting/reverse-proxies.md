# Reverse Proxies (Caddy, Cloudflare & Nginx)

Realtor's default Compose stack places **Caddy 2** directly in front of
`reeltor-web` as the sole public ingress on ports `80` and `443`. All services
(Next.js pages, `/api/*`, `/api/media/*`, `/api/uploads/*`, and messaging
webhooks) are served from **one origin (`APP_URL`)**.

## 1. Default Caddy 2 (Included)

`deploy/Caddyfile` handles:

- Automatic Let's Encrypt TLS certificates (or internal local CA for
  `--domain localhost`)
- Stripping spoofable incoming forwarding headers (`X-Forwarded-For`,
  `X-Forwarded-Proto`, `X-Real-IP`) before setting trusted values
- Suppressing HSTS on `localhost` so local trials do not lock your browser
- Streaming large video/photo uploads and HTTP `206` Range responses without
  buffering timeouts

## 2. Behind Cloudflare Proxy (Orange Cloud)

If you proxy your domain through Cloudflare:

1. Set `EDGE=cloudflare` in `.env` and run `docker compose up -d caddy`. This
   switches Caddy to `deploy/Caddyfile.cloudflare`, which trusts Cloudflare's
   published edge CIDRs in `deploy/cloudflare-cidrs.caddy` so per-IP login
   lockouts and rate limits see the real visitor IP instead of Cloudflare's
   edge IP.
2. Set Cloudflare SSL/TLS mode to **Full (strict)**.
3. Ensure Cloudflare's upload size limit covers your property photo uploads
   (100 MB on the Free plan is plenty for listing photos).
4. Keep **Automatic Bot Fight Mode** from blocking `/api/whatsapp/webhook`,
   `/api/telegram/webhook`, and `/api/media/*` by adding a WAF skip rule if
   needed.

## 3. Running Behind Your Own Nginx / Traefik / Cloud Load Balancer

You have two supported patterns when terminating TLS outside Docker Compose:

- **Keep bundled Caddy in HTTP-only mode (recommended):** Set
  `TLS_TERMINATION=proxy` (requires `EDGE=none`) and `TRUSTED_PROXY_CIDRS="<your-proxy-cidr>"`
  in `.env`, bind `HTTP_PORT=127.0.0.1:8080`, and proxy from your host Nginx /
  Traefik / load balancer to `http://127.0.0.1:8080`. Caddy continues to enforce
  per-route body limits, SSE flushing, and security headers while your outer
  proxy owns TLS.
- **Proxy directly to `reeltor-web`:** Bind `reeltor-web` to loopback
  (`127.0.0.1:3000`) and configure your proxy with:

```nginx
server {
    listen 443 ssl http2;
    server_name listings.example.com;

    # Allow high-resolution listing photo & video uploads
    client_max_body_size 100m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;

        # Required for Range streaming & SSE / long-lived chat responses
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 120s;
    }
}
```

### Proxy Checklist

- `APP_URL` in `.env` **must** match the exact public `https://` origin users
  open in their browser (used for Auth.js cookies/callbacks, signed upload URLs,
  and webhook verification).
- Never expose PostgreSQL (`5432`), Redis (`6379`), or `reeltor-worker` to the
  public internet.
- Ensure your proxy strips untrusted `X-Forwarded-For` headers from external
  clients so rate limits cannot be spoofed.
