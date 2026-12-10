# Security Hardening

Realtor ships with secure defaults, but as a self-hoster you operate the server,
TLS, secrets, and backups. Complete this checklist before inviting real buyers
or brokerage agents.

## Before You Go Live

- [ ] **Unique strong secrets:** Generate fresh random values (`>= 32` chars)
  for `AUTH_SECRET`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`,
  `MARKETING_RETENTION_HMAC_KEY`, and optionally `APP_ENCRYPTION_KEY`. Keep
  `.env` readable only by root/operator (`chmod 600 .env`).
- [ ] **Remove bootstrap password:** Confirm `ADMIN_PASSWORD` is no longer in
  `.env` after first-run setup (handled automatically by `deploy/install.sh`).
- [ ] **Verify `/setup` is closed:** `curl -i https://your-domain.example/api/setup`
  must return `404 Not Found` once your admin account exists.
- [ ] **Lock down registration:** Keep `REGISTRATION_MODE=invite` (default) or
  `closed` unless you intentionally run an open multi-agent hub. If using
  `open`, enable `CAPTCHA_PROVIDER=altcha` (zero-account PoW) or `turnstile`.
- [ ] **Network isolation:** Only ports `80` and `443` (and hardened SSH)
  should be reachable externally. PostgreSQL and Redis run on an internal Docker
  network (`internal: true`) with authenticated `REDIS_URL` (`redis://:<pass>@redis:6379`).
- [ ] **HTTPS everywhere:** Serve exclusively over `https://` with `APP_URL`
  matching your HTTPS origin so Auth.js session cookies stay `Secure` and
  `HttpOnly`.
- [ ] **Webhook secrets:** If enabling Telegram webhooks, set
  `TELEGRAM_WEBHOOK_SECRET`. If enabling Meta WhatsApp Cloud API, always set
  `WA_META_APP_SECRET` so `X-Hub-Signature-256` signatures are enforced.
- [ ] **Off-site backups tested:** Run at least one restore drill (see
  [backups.md](backups.md)).

## Built-In Security Controls

| Control | Implementation |
| --- | --- |
| **Password hashing & lockout** | `crypto.scrypt` per-user salts, ≥ 12-char policy, IP rate limits, `failed_login_attempts` / `locked_until`, `session_version` revocation. |
| **OAuth anti-takeover** | Google OAuth never auto-links onto an unverified password account (`emailVerified !== null` required). |
| **Encrypted runtime secrets** | `instance_settings` secret rows encrypted with AES-256-GCM (`packages/db/src/secret-crypto.ts`), masked in admin API responses, never leaked by `/api/instance`. |
| **Storage isolation** | Traversal-safe `/api/media/*` with `CSP: default-src 'none'; sandbox` & `nosniff`; private prefixes (`wa-media/`, `voice-samples/`, `users/*/marketing/`) require HMAC signatures; `/api/uploads/[token]` enforces HMAC + active upload intent + streaming byte cap. |
| **SSRF protection** | URL scrapers (`packages/scrapers`), media fetchers, and `/api/admin/integrations/:group/test` block private/loopback/metadata IP ranges (with explicit allowlisting only for configured local AI endpoints). |
| **Container hardening** | Non-root `node` user, `no-new-privileges`, `cap_drop: [ALL]`, memory limits, and log rotation in `deploy/docker-compose.yml`. |

## Rotating Encryption Keys (`APP_ENCRYPTION_KEY`)

1. Set `APP_ENCRYPTION_KEY_PREVIOUS` to your old key (or old `AUTH_SECRET` if
   derived).
2. Set `APP_ENCRYPTION_KEY` to a new 32-byte key (`openssl rand -base64 32`).
3. Restart `web` and `worker`. Re-save any encrypted settings in **Settings →
   Integrations & Keys** to re-encrypt them under the new key, then remove
   `APP_ENCRYPTION_KEY_PREVIOUS`.

## Reporting Vulnerabilities

See [SECURITY.md](../../SECURITY.md) for coordinated private disclosure.
