# Trademarks

The Realtor source code is licensed under the Apache License 2.0 (see
`LICENSE`). Section 6 of that licence states that it "does not grant permission
to use the trade names, trademarks, service marks, or product names of the
Licensor". This file explains what that means for the **Realtor** name and
logo, and how to self-host or white-label your own deployment.

## What the marks are

"Realtor", the Realtor wordmark and emblem, and the Realtor favicons and app
icons are project marks of the Realtor project maintainers. These files carry
the project logo and icons:

- `apps/web/public/brand/*`
- `apps/web/public/favicon*`, `apps/web/public/apple-touch-icon.png`,
  `apps/web/public/icon-192.png`, `apps/web/public/icon-512.png`,
  `apps/web/public/maskable-icon-512.png`

These files are included in the repository so the project builds and runs out
of the box. Their inclusion does not license the marks.

## Allowed without asking

- **Self-hosting.** Running an unmodified or modified copy for yourself, your
  real-estate practice, or your own brokerage, including for evaluation and
  internal operations.
- **Nominative use.** Saying that your software is "based on Realtor", is "a
  fork of Realtor", or "works with Realtor", or describing Realtor accurately
  in articles, talks, comparisons, and documentation.
- **Preserving attribution.** Linking to the upstream project and keeping the
  copyright and `NOTICE` attributions that the Apache License 2.0 requires.

## White-labeling & rebranding forks

If you offer a fork or modified build to third parties as a hosted service or
distributed product, give it your own name and logo so users do not mistake it
for the upstream project or an official service.

Realtor supports runtime white-labeling without rebuilding container images.
Configure these settings in `.env` or from **Settings → Branding** (stored in
`instance_settings` and exposed to the client via `GET /api/instance`):

| Setting | Default | Set it to |
| --- | --- | --- |
| `PRODUCT_NAME` | `Realtor` | Your product or brokerage name |
| `COMPANY_NAME` | `PRODUCT_NAME` | The name of the operating organisation |
| `LEGAL_ENTITY` | `COMPANY_NAME` | Legal entity name shown in footers and legal pages |
| `LOGO_URL` | Bundled emblem | An `https://` URL or root-relative path to your logo |
| `BRAND_COLOR` | Built-in palette | Optional primary hex accent colour (colours are not marks) |
| `SUPPORT_EMAIL` | Unset | Your operator support address |
| `SECURITY_EMAIL` | `SUPPORT_EMAIL` | Your security contact address |
| `LEGAL_TERMS_URL` | Built-in terms page | Optional link to your own terms of service |
| `LEGAL_PRIVACY_URL` | Built-in privacy page | Optional link to your own privacy policy |

Some static assets are bundled into the web image and are not replaced by
runtime settings alone. If you distribute a rebranded build, also replace the
icons and favicons in `apps/web/public/` listed above.

Keep `LICENSE`, `NOTICE`, and `LICENSES/` intact. Rebranding changes the
product identity, not the software licence or third-party attributions.

Do not use "Realtor" or a confusingly similar mark or logo as the name of your
hosted product, company, domain, or app-store listing, and do not imply that
the upstream project authors endorse or operate your service.

## Third-party marks

The names and logos of AI providers, messaging platforms (WhatsApp, Telegram),
cloud storage vendors, calendar services, and hosting platforms referenced in
this repository belong to their respective owners. They appear solely to
identify integrations. The Apache License does not cover them, and their
presence does not imply endorsement.

## Questions

For trademark permission beyond what this policy allows, open a discussion or
issue on the upstream repository.
