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
| **Password hashing & lockout** | `crypto.scrypt` per-user salts, ≥ 12-char policy, rate limits per IP and per IP + email, an account-wide lock (`failed_login_attempts` / `locked_until`) against guessing from many addresses, `session_version` revocation. |
| **OAuth anti-takeover** | Google OAuth never auto-links onto an unverified password account (`emailVerified !== null` required). A linked Google account opens only the account with the same address, and an old session cookie is never accepted as proof of ownership during a Google sign-in. |
| **Encrypted runtime secrets** | `instance_settings` secret rows encrypted with AES-256-GCM (`packages/db/src/secret-crypto.ts`), masked in admin API responses, never leaked by `/api/instance`. |
| **Photo location** | GPS data is removed from listing photos and agent portraits when they are saved. The first start after an upgrade to 1.5 does the same for older ones; a CDN in front of storage may keep its old copy until it expires. Public pages and the web chat show resized copies, which never contain it. |
| **Storage isolation** | Traversal-safe `/api/media/*` with `CSP: default-src 'none'; sandbox` & `nosniff`; private prefixes (`wa-media/`, `voice-samples/`, `users/*/marketing/`) require HMAC signatures; `/api/uploads/[token]` enforces HMAC + active upload intent + streaming byte cap. |
| **SSRF protection** | URL scrapers (`packages/scrapers`), media fetchers, and `/api/admin/integrations/:group/test` block private/loopback/metadata IP ranges (with explicit allowlisting only for configured local AI endpoints). |
| **Container hardening** | Non-root `node` user, `no-new-privileges`, `cap_drop: [ALL]`, memory limits, and log rotation in `deploy/docker-compose.yml`. |

## Rotating Encryption Keys (`APP_ENCRYPTION_KEY`)

The key encrypts the secrets saved in **Settings → Integrations & Keys** and the
tokens of connected Google calendars. Without `APP_ENCRYPTION_KEY`, it is derived
from `AUTH_SECRET`.

1. Set `APP_ENCRYPTION_KEY_PREVIOUS` to your old `APP_ENCRYPTION_KEY`. If you
   never had one and are replacing `AUTH_SECRET`, set it to the old
   `AUTH_SECRET`. If you only add an `APP_ENCRYPTION_KEY` and keep
   `AUTH_SECRET`, leave it unset: the old values stay readable.
2. Set `APP_ENCRYPTION_KEY` to a new 32-byte key (`openssl rand -base64 32`).
3. Run `docker compose up -d` in the install directory, so that `web` and
   `worker` get the new values (`docker compose restart` does not re-read
   `.env`).
4. When `worker` starts, it stores the saved secrets under the new key. Check
   with `docker compose logs worker | grep "encryption key"`. If a line says
   `no configured encryption key can read`, the previous key is wrong: fix it, or
   type those values again in **Settings → Integrations & Keys**. Calendar tokens
   move by themselves when they are next refreshed, about once an hour.
5. After a day, remove `APP_ENCRYPTION_KEY_PREVIOUS` and run
   `docker compose up -d` again. An agent whose calendar could not be refreshed
   in that time has to connect it again. Database backups made before step 3
   still need the old key, so keep it with them.

## Reporting Vulnerabilities

See [SECURITY.md](../../SECURITY.md) for coordinated private disclosure.
