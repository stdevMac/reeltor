# Email Configuration

Realtor sends transactional emails for viewing booking requests (including
`viewing.ics` calendar attachments), viewing reminders, agent daily briefings,
owner reports, ops alerts, and optional magic-link sign-ins through a single
`EmailTransport` interface (`packages/storage-notify/src/email.ts`).

Configure email either in `.env` or live in **Settings → Integrations & Keys →
Email** (with a built-in **Test Connection** button).

## 1. `EMAIL_PROVIDER=log` (Default — Zero Accounts)

When no SMTP or Resend credentials are set, Realtor logs every outgoing email as
structured JSON to container stdout (including any extracted magic-link URL for
local testing). No external account is required.

In local development (`docker-compose.yml`), you can point SMTP at the bundled
**Mailpit** container (`SMTP_HOST=mailpit`, `SMTP_PORT=1025`) to inspect
rendered HTML emails and `.ics` attachments in a browser inbox.

## 2. `EMAIL_PROVIDER=smtp` (Any SMTP Server — Recommended)

Works with Postmark SMTP, Amazon SES, Brevo, Mailgun, Fastmail, Migadu,
self-hosted Stalwart/Postfix, or Mailpit:

```env
EMAIL_PROVIDER=smtp
EMAIL_FROM="Acme Realty <no-reply@example.com>"
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=no-reply@example.com
SMTP_PASS=<smtp-password>
SMTP_SECURE=false   # set true for implicit TLS on port 465; false uses STARTTLS on 587
```

- Supports UTF-8 HTML/text bodies and MIME attachments (`viewing.ics`).
- Ensure your sending domain has valid **SPF**, **DKIM**, and **DMARC** DNS
  records so buyer viewing confirmations do not land in spam.

## 3. `EMAIL_PROVIDER=resend` (Resend API)

```env
EMAIL_PROVIDER=resend
EMAIL_FROM="Acme Realty <no-reply@example.com>"
RESEND_API_KEY=re_...
```

> **Verify your domain first:** Resend rejects emails sent from an unverified
> `EMAIL_FROM` domain at send time. Always verify the domain in your Resend
> dashboard and click **Test Connection** in Settings → Integrations & Keys.

## Magic-Link Sign-In

Once `EMAIL_PROVIDER` is configured to `smtp` or `resend` with valid credentials,
Auth.js automatically enables the passwordless email magic-link sign-in option
alongside email + password (`scrypt`).

## Compliance Footer

If you enable promotional/digest emails to US recipients, set
`BUSINESS_POSTAL_ADDRESS` so Realtor includes your physical mailing address
alongside the signed one-click unsubscribe link (`/api/email/unsubscribe`).
