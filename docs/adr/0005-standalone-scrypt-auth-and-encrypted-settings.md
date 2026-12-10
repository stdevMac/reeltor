# 0005. Standalone scrypt Auth, First-Run Setup, and AES-256-GCM Settings

- Status: Accepted
- Date: 2026-11-27

## Context

Previously, signing in required configuring either Google OAuth or a verified
Resend domain, and changing any integration key required SSHing into the server,
editing `.env`, and restarting containers—plus 6 build-time `NEXT_PUBLIC_*`
arguments forced image rebuilds per domain.

## Decision

We make authentication standalone and configuration runtime-first:

1. **Native email + password auth (`scrypt`)**: `packages/db/src/password.ts`
   hashes passwords with Node.js built-in `crypto.scrypt` (zero native C++
   bcrypt/argon2 Alpine build issues) and enforces a strong password policy
   (≥ 12 characters, ≥ 5 distinct characters, rejecting common defaults).
   `users` tracks `role` (`admin`/`member`), `session_version`,
   `failed_login_attempts`, and `locked_until`. Google OAuth and email magic
   links register dynamically only when configured; Google OAuth refuses blind
   account linking unless `existingUser.emailVerified !== null`.
2. **Three admin bootstrap paths & `REGISTRATION_MODE=invite|open|closed`**:
   - Browser **`/[locale]/setup`** wizard active strictly while
     `SELECT count(*) FROM users === 0` behind `pg_advisory_xact_lock`,
     returning HTTP `404` thereafter.
   - Idempotent `ADMIN_EMAIL` + `ADMIN_PASSWORD` boot hook (`install.sh` strips
     the generated password from `.env` after boot).
   - CLI `scripts/admin-cli.ts` (`create`, `reset-password`, `invite`,
     `bootstrap`).
3. **Hybrid AES-256-GCM runtime settings (`instance_settings`)**:
   `packages/db/src/settings-store.ts` resolves `instance_settings (DB) →
   process.env → safe default`, or `process.env → safe default` when
   `SETTINGS_LOCK_ENV=true` (for GitOps). Secret rows are encrypted at rest
   using `APP_ENCRYPTION_KEY` (or HKDF-SHA256 derived from `AUTH_SECRET`),
   masked in admin responses, and invalidated cross-process via Redis pub/sub
   (`reeltor:settings:invalidated`) so `reeltor-worker` picks up new API keys
   immediately without restarting.
4. **Zero build-time deployment vars**: Public non-secret instance branding and
   capabilities are served dynamically via `GET /api/instance`, so one container
   image deploys to any domain without rebuilding.

## Consequences

- **Easier:** Non-technical operators deploy once, complete `/setup` in a
  browser, and paste optional API keys with live SSRF-protected **Test
  Connection** checks; GitOps teams can lock settings via `SETTINGS_LOCK_ENV=true`.
- **Harder:** Rotating `AUTH_SECRET` without an explicit `APP_ENCRYPTION_KEY`
  requires setting `APP_ENCRYPTION_KEY_PREVIOUS` during rotation so existing
  encrypted `instance_settings` rows decrypt cleanly.
- **Accepted:** `AUTH_SECRET` (or `APP_ENCRYPTION_KEY`) is the root of trust
  for stored integration secrets and must be backed up securely alongside
  PostgreSQL.
