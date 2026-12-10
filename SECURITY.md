# Security Policy

Realtor handles agent accounts, encrypted integration API keys, buyer contact
details, and messaging webhooks. We take vulnerability reports seriously and
appreciate responsible disclosure.

## Reporting a Vulnerability

**Do not open a public GitHub issue, pull request, or discussion for a security
vulnerability.**

Report vulnerabilities privately using GitHub's **Private Vulnerability
Reporting** feature on this repository (**Security** tab → **Report a
vulnerability**). If private reporting is unavailable in your fork, contact the
instance's `SECURITY_EMAIL` or open a minimal placeholder issue asking for a
private security contact without disclosing exploit details.

### What to Include

- Affected component (`apps/web`, `apps/worker`, `packages/*`, `deploy/`, or
  container image) and version/commit SHA.
- Step-by-step reproduction against a **local or self-hosted instance you
  control**.
- Impact assessment (who can exploit it, and what data, credentials, or
  privileges are exposed).
- Minimal proof-of-concept request or test case.

## Supported Versions

Security fixes land on `main` and are published in the latest `1.x` release.
Older minor releases do not receive backports—upgrade to the latest release to
receive security patches.

## Response Targets

Realtor is community-maintained with no commercial SLA. Best-effort targets:

| Stage | Target |
| --- | --- |
| Initial acknowledgement | 5 business days |
| Triage & severity assessment | 10 business days |
| Critical / High fix release | 30 days from confirmation |
| Medium / Low fix release | 90 days or next release |

We follow coordinated disclosure and ask for up to 90 days (or until a fix is
released, whichever comes first) before public disclosure.

## Scope

**In scope:**

- Authentication (`scrypt` credentials, lockout, `session_version`, Google
  OAuth email-verification account-linking guards, `/setup` first-run advisory
  lock, `REGISTRATION_MODE` enforcement).
- Multi-tenant / brokerage workspace isolation (`organizations`, `org_members`,
  RBAC roles, workspace-scope triggers).
- Encrypted `instance_settings` (AES-256-GCM + HKDF-SHA256 key derivation and
  masked admin responses).
- Storage proxy (`GET /api/media/[...key]` traversal/private-prefix checks,
  `PUT /api/uploads/[token]` HMAC + byte-cap enforcement).
- SSRF protections in URL scrapers (`packages/scrapers`), media downloads, and
  admin `Test Connection` endpoints.
- Webhook signature verification (Meta WhatsApp `X-Hub-Signature-256`, Telegram
  secret token, Evolution API webhook auth).
- AI prompt injection that crosses a tenant or tool-permission boundary.
- Deployment templates (`deploy/`, Dockerfiles, Caddyfiles, backup/restore).

**Out of scope:**

- Testing against hosted instances you do not own or operate.
- Findings requiring an already compromised server, database, or `AUTH_SECRET`.
- Vulnerabilities inside third-party services (LLM providers, Meta, Telegram,
  cloud storage vendors).

## Known Limitations for Self-Hosters

- **You own your deployment's operational security**: TLS termination, strong
  unique secrets (`AUTH_SECRET`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`,
  `APP_ENCRYPTION_KEY`), host OS updates, firewalls, and tested backups.
- **Reverse proxy trust**: Always run behind Caddy (default) or a properly
  configured reverse proxy that strips spoofable forwarding headers so per-IP
  rate limits and login lockouts work accurately. See
  [docs/self-hosting/reverse-proxies.md](docs/self-hosting/reverse-proxies.md).
- **External AI & messaging providers**: When you configure an external LLM,
  STT, TTS, or messaging API key, listing data and buyer messages are sent to
  that provider. Use local models (Ollama, Kokoro-FastAPI, Speaches) if data
  must never leave your server.
- **Evolution API QR sidecar (`--profile whatsapp-qr`)**: Unofficial WhatsApp
  QR automation carries Meta Terms of Service risks (including number bans) and
  runs as an opt-in third-party container. For production compliance, prefer
  built-in Web Chat, Telegram Bot, or the official Meta WhatsApp Cloud API.
