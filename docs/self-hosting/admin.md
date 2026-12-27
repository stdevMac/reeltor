# Admin, Authentication & Registration

Realtor ships with standalone email + password authentication (`crypto.scrypt`)
and requires zero external identity providers.

## Creating the First Admin

You have three equivalent paths:

### 1. Browser Setup Wizard (`/setup`)
When `SELECT count(*) FROM users` is `0`, visiting `/` redirects to `/setup`.
Submitting the form acquires a PostgreSQL transaction advisory lock
(`pg_advisory_xact_lock`), creates the initial `role='admin'` user, optionally
saves initial settings, and permanently disables `/setup` (returns `404`
thereafter).

### 2. Environment Bootstrap Hook
Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` on first boot (used by `install.sh`).
The hook is idempotent—it never overwrites an existing admin—and `install.sh`
removes the plaintext `ADMIN_PASSWORD` from `.env` immediately after bootstrap.

### 3. Admin CLI (`scripts/admin-cli.ts`)
Run inside the `worker` container or from a repo checkout (passwords are always
passed via stdin so they never appear in `ps` or shell history):

```sh
# Create an admin user
printf '%s' 'YourStrongPassphrase123!' | \
  docker compose exec -T worker node_modules/.bin/tsx scripts/admin-cli.ts create \
    --email admin@example.com --name "Platform Admin" --role admin --password-stdin

# Reset a user's password (also increments session_version to revoke old sessions)
printf '%s' 'NewStrongPassphrase456!' | \
  docker compose exec -T worker node_modules/.bin/tsx scripts/admin-cli.ts reset-password \
    --email agent@example.com --password-stdin

# Generate a single-use registration invite code
docker compose exec -T worker node_modules/.bin/tsx scripts/admin-cli.ts invite \
  --email newagent@example.com --role member --expires-hours 72
```

## Password Policy & Brute-Force Protection

Enforced by `packages/db/src/password.ts` and `apps/web/src/auth.ts`:

- Minimum **12 characters**, at least **5 distinct characters**, rejecting
  common defaults and placeholder values.
- Hashed with Node.js built-in `crypto.scrypt` using a per-user random salt.
- Login attempts are rate-limited by IP and tracked per user via
  `failed_login_attempts` and `locked_until`.
- Resetting a password increments `users.session_version`, immediately
  invalidating active JWT sessions.

## Registration Modes (`REGISTRATION_MODE`)

| Mode | Behaviour | Best For |
| --- | --- | --- |
| `invite` *(default)* | New accounts require an unexpired invite code created in `/app/admin` or via `admin-cli.ts invite`. A team join link also works, for the invited email only. | Solo agents & private brokerages |
| `open` | Anyone can register at `/sign-up` (combine with `CAPTCHA_PROVIDER=altcha` or `turnstile`). | Community / multi-agent hubs |
| `closed` | Public registration is disabled; only admins create accounts via CLI or admin API. | Locked-down single-operator installs |

## Optional Auth Providers

- **Google OAuth**: Set `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` (callback
  URL: `${APP_URL}/api/auth/callback/google`). For security, Realtor refuses
  automatic linking onto an existing password account unless
  `existingUser.emailVerified` is set.
- **Email Magic Links**: Automatically enabled once `EMAIL_PROVIDER` is set to
  `smtp` or `resend` with valid credentials.

## Locking UI Settings for GitOps (`SETTINGS_LOCK_ENV`)

By default, admins can manage branding and integration API keys in **Settings →
Integrations & Keys** (stored encrypted in `instance_settings`). If your
organisation manages all configuration declaratively via Terraform, Kubernetes,
or `.env` files, set:

```env
SETTINGS_LOCK_ENV=true
```

When locked, `/api/admin/settings` becomes read-only and all runtime lookups
read exclusively from `process.env` and built-in defaults.
