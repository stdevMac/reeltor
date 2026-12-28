<!-- Updated: 2026-12-27 | Token estimate: ~1400 | OSS storefront root, /setup, 5-tab Settings -->

# Frontend

Next.js 15 App Router under `apps/web/src/app/[locale]/...`. Locales are
`en`, `es-AR`, and `pt-BR`, resolved by middleware and backed by `packages/i18n`
with runtime `{brand}` substitution from `GET /api/instance`.

## Route Tree

```text
/[locale]
├── (marketing)/                  Public entry & legal pages
│   ├── page.tsx                  Dynamic root:
│   │                               • needsSetup (0 users) → redirect /setup
│   │                               • 1 published agent (or PRIMARY_AGENT) → agent storefront directly at /
│   │                               • multiple published agents → clean brokerage/agent directory
│   │                               • 0 published agents → /app (if signed in) or /sign-in
│   ├── help/page.tsx             Self-hosted help centre & [slug] articles
│   ├── privacy/page.tsx          Privacy policy (or redirects/links to LEGAL_PRIVACY_URL)
│   └── terms/page.tsx            Terms of service (or LEGAL_TERMS_URL)
├── setup/page.tsx                4-step First-Run Setup Wizard (active ONLY when 0 users exist; 404 thereafter)
├── (auth)/                       Auth.js v5 standalone auth
│   ├── sign-in/[[...sign-in]]    Email + password (scrypt) + optional Google OAuth + optional magic link
│   ├── sign-in/check-email       Magic-link confirmation screen
│   ├── sign-up, /register        Registration (enforces REGISTRATION_MODE=invite|open|closed)
│   ├── forgot-password/          Self-service password reset request screen
│   └── reset-password/           Token-gated password reset form
├── u/[slug]/                     Public agent storefront
│   ├── page.tsx                  Agent bio, active listings grid, map, contact CTA
│   └── listings/[listingSlug]    Public listing detail + 2-way Web Chat + book-a-viewing flow
├── p/[slug]/                     Short listing link & direct viewing booking (/p/[slug]/book)
├── v/[slug]/                     Public video share landing page (Range-scrubbed <video>)
├── vi/[token]/                   Buyer self-service viewing confirmation / reschedule / cancel
├── demo/                         Seeded demo showcase (/demo and /demo/[slug]); /try redirects to /demo
└── app/                          Authenticated agent & brokerage dashboard
    ├── page.tsx                  Dashboard overview + unified dismissible Setup Checklist
    ├── onboarding/               Guided profile & first-listing onboarding (+ /interview)
    ├── listings/                 Listing list, /new, /[id], /import (URL & Paste Text), /import/bulk, /company
    ├── videos/                   Video studio (/videos and /videos/[id]) — 9:16, 1:1, 16:9 Ken-Burns or AI
    ├── marketing/                Social poster studio (1:1 & 9:16 Satori posters + captions)
    ├── inbox/                    Unified buyer inbox (2-way Web Chat + Telegram + WhatsApp)
    ├── leads/                    Buyer CRM pipeline, stages, match scores
    ├── agenda/                   Viewing calendar & upcoming bookings
    ├── availability/             Weekly availability windows, overrides, Google Calendar / .ics feed
    ├── reports/                  Owner reports & listing performance analytics
    ├── whatsapp/                 Channel connection status (Meta Cloud API, Evolution QR with ToS banner, Telegram)
    ├── team/                     Brokerage organization members, roles, optional monthly quotas, /join
    ├── settings/                 Consolidated Settings Hub (Profile & Public Page, AI & Qualification, Branding, Integrations & Keys with Test Connection, Account & Data Export)
    └── admin/                    Platform admin console (users, invite codes, system health, queues)
```

## Runtime Branding & Configuration

- **Zero build-time `NEXT_PUBLIC_*` deployment dependencies**: All branding
  (`PRODUCT_NAME`, `COMPANY_NAME`, `LEGAL_ENTITY`, `LOGO_URL`, `BRAND_COLOR`,
  `SUPPORT_EMAIL`, `SECURITY_EMAIL`) and feature flags (`authProviders`,
  `captcha`, `capabilities`) load at runtime from `getInstanceConfig()`
  (`apps/web/src/lib/instance-config.ts`) and `GET /api/instance`.
- **Single container image**: One `reeltor-web` image runs on any domain or
  white-label brand without rebuilding.

## Styling, Chrome & i18n

- **Design system**: Tailwind CSS 3.4 with `canvas` + `sand` dark/editorial
  palette, self-hosted `Geist` font, `@phosphor-icons/react` icons, and
  `framer-motion` animations.
- **Navigation chrome**: 3 clean sidebar sections (Core workflow, Channels &
  Growth, Workspace & Settings) plus a single dismissible Setup Checklist on the
  dashboard.
- **Forms with a server action**: a refused save returns `{ error }`, it does not
  redirect: Next rebuilds the form after a redirect and what was typed is lost. Use
  `useSaveForm` (`src/lib/use-save-form.ts`) or `SaveForm`.
- **i18n**: All user-facing strings live in `packages/i18n` across `en`,
  `es-AR`, and `pt-BR`. Never hardcode `"Realtor"` in UI strings—use `{brand}`
  placeholders so runtime white-labeling updates every surface automatically.
