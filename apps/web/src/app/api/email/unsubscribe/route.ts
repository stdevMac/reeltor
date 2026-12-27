/**
 * Public marketing-email unsubscribe endpoint (CAN-SPAM / RFC 8058).
 *
 * The two promotional activation nudges (sandbox-abandon, create-first-video)
 * carry a one-click unsubscribe link + a `List-Unsubscribe` header pointing
 * here. NO auth/session: the recipient may not be signed in (and one-click
 * unsubscribe per RFC 8058 must work without any interaction beyond the click).
 * Authorization rides entirely in the HMAC-signed token — only someone holding
 * a token we signed for a given userId can suppress that user.
 *
 *   GET   The human-visible footer link. Read-only: verifies the token and
 *         renders a localized CONFIRM page containing a one-button
 *         `<form method="POST">` that re-posts the same token. It does NOT
 *         mutate. This matters because corporate mail security (Outlook
 *         SafeLinks, Mimecast, Proofpoint) and client prefetchers issue GETs
 *         against every URL in an email BEFORE any human click — a mutating
 *         GET would silently opt those recipients out. RFC 8058 deliberately
 *         makes the actual opt-out a POST for exactly this reason.
 *   POST  Performs the idempotent suppression UPDATE
 *         (users.marketing_opt_out_at = now()) and returns a localized
 *         "you're unsubscribed" page. This serves BOTH the human confirm-form
 *         submit (they land on a friendly HTML page) and the RFC 8058
 *         one-click bot (driven by `List-Unsubscribe-Post:
 *         List-Unsubscribe=One-Click` — a 200 is all it needs; the HTML body
 *         is harmless to it). No body is read.
 *
 * Suppression is idempotent: a second click leaves the original opt-out
 * timestamp untouched (we only set it when currently NULL), so the response is
 * always "you're unsubscribed" without churn.
 *
 * This ONLY governs promotional email. Transactional email (magic link,
 * receipts, lead/escalation/viewing alerts, video-ready/failed, welcome,
 * dunning, usage warnings) ignores marketing_opt_out_at entirely.
 */
import { NextResponse } from 'next/server';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db, getSetting, users } from '@reeltor/db';
import {
  verifyUnsubscribeToken,
  type UnsubscribeLocale,
} from '@reeltor/storage-notify/email-unsubscribe';

export const runtime = 'nodejs';
// Never cache: the POST mutates and the rendered pages reflect per-token state.
export const dynamic = 'force-dynamic';

/**
 * Verify the token WITHOUT mutating. Returns the verified locale (token-embedded,
 * else the es-AR default) on success, or null when the token is missing/forged.
 * No DB access — this is the read-only check the GET handler relies on so that
 * scanner/prefetch GETs never opt anyone out.
 */
function checkToken(token: string | null): { locale: UnsubscribeLocale } | null {
  const payload = verifyUnsubscribeToken(token);
  if (!payload) return null;
  // es-AR is the product default market; fall back to it when the token carried
  // no locale (older links / unknown locale).
  return { locale: payload.locale ?? 'es-AR' };
}

/**
 * Validate the token and suppress marketing email for the user. Returns the
 * verified locale on success, or null when the token is missing/forged.
 * Idempotent: only stamps the timestamp when it is currently NULL. POST-only —
 * the GET handler must never call this.
 */
async function applyOptOut(
  token: string | null,
): Promise<{ locale: UnsubscribeLocale } | null> {
  const payload = verifyUnsubscribeToken(token);
  if (!payload) return null;

  // Idempotent stamp — leave an existing opt-out time untouched. A foreign /
  // already-deleted userId simply matches zero rows; that's still a success
  // from the recipient's perspective ("you won't get these"), so we don't 404.
  // DB failures propagate (→ 500) rather than silently claiming success — a
  // broken opt-out that looks like it worked is a compliance liability worse
  // than an honest error the user can retry.
  await db
    .update(users)
    .set({ marketingOptOutAt: sql`now()` })
    .where(and(eq(users.id, payload.userId), isNull(users.marketingOptOutAt)));

  // es-AR is the product default market; fall back to it when the token carried
  // no locale (older links / unknown locale).
  return { locale: payload.locale ?? 'es-AR' };
}

export async function POST(req: Request) {
  const token = new URL(req.url).searchParams.get('token');
  try {
    const res = await applyOptOut(token);
    if (!res) {
      // Bots/clients that POST the one-click endpoint don't render HTML, but a
      // human who submitted the confirm form does — JSON is fine for the
      // forged-token edge (the confirm form only ever carries a token we just
      // verified on the GET, so this path is effectively bot-only).
      return NextResponse.json({ error: 'invalid_token' }, { status: 400 });
    }
    // HTML 200: friendly landing for the human form submit; a plain 200 is all
    // the RFC 8058 one-click bot needs (it ignores the body).
    return htmlResponse(confirmedPage(res.locale, await brandName()), 200);
  } catch (err) {
    console.error('[email.unsubscribe] POST failed', {
      err: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: 'server_error' }, { status: 500 });
  }
}

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token');
  // Read-only: NEVER mutate on GET (scanners/prefetchers hit this before any
  // human). Verify the token and render either the confirm form or the
  // invalid-link page.
  const checked = checkToken(token);
  if (!checked) {
    // Don't reveal whether the token was malformed vs. forged — just show the
    // generic invalid-link page. Default locale for an unparseable token.
    return htmlResponse(errorPage('es-AR', await brandName()), 400);
  }
  // Re-post the SAME token so the POST handler can re-verify it.
  return htmlResponse(confirmPage(checked.locale, token ?? '', await brandName()), 200);
}

// ── localized pages ──────────────────────────────────────────────────────────
// Inline strings (no i18n catalog) to keep this leaf endpoint dependency-light
// and self-contained, matching the inline-copy convention in notify.ts. es-AR
// is voseo.

interface ConfirmCopy {
  title: string;
  heading: string;
  body: string;
  button: string;
  note: string;
}

// The CONFIRM page (GET): asks the recipient to click the button to finish
// opting out. The button submits a POST — nothing happens until they do.
const CONFIRM_COPY: Record<UnsubscribeLocale, ConfirmCopy> = {
  en: {
    title: 'Unsubscribe · {brand}',
    heading: 'Unsubscribe from {brand} emails?',
    body: "Click the button below to stop receiving {brand} product tips and activation emails.",
    button: 'Unsubscribe',
    note: 'This only stops promotional email. Account notices still reach you.',
  },
  'es-AR': {
    title: 'Darte de baja · {brand}',
    heading: '¿Querés darte de baja de los correos de {brand}?',
    body: 'Tocá el botón de abajo para dejar de recibir novedades y recordatorios de {brand}.',
    button: 'Darme de baja',
    note: 'Esto solo frena los correos promocionales. Los avisos de tu cuenta te siguen llegando.',
  },
  'pt-BR': {
    title: 'Cancelar inscrição · {brand}',
    heading: 'Cancelar a inscrição nos e-mails de {brand}?',
    body: 'Clique no botão abaixo para parar de receber novidades e lembretes de {brand}.',
    button: 'Cancelar inscrição',
    note: 'Isso só interrompe os e-mails promocionais. Avisos da sua conta continuam chegando.',
  },
};

interface ConfirmedCopy {
  title: string;
  heading: string;
  body: string;
  note: string;
}

// The CONFIRMED page (POST result): the opt-out has happened.
const CONFIRMED_COPY: Record<UnsubscribeLocale, ConfirmedCopy> = {
  en: {
    title: 'Unsubscribed · {brand}',
    heading: "You're unsubscribed",
    body: "You won't receive any more {brand} product tips or activation emails.",
    note: 'This only stops promotional email. Account notices still reach you.',
  },
  'es-AR': {
    title: 'Baja confirmada · {brand}',
    heading: 'Te diste de baja',
    body: 'No vas a recibir más correos de novedades ni recordatorios de {brand}.',
    note: 'Esto solo frena los correos promocionales. Los avisos de tu cuenta te siguen llegando.',
  },
  'pt-BR': {
    title: 'Cancelamento confirmado · {brand}',
    heading: 'Você cancelou a inscrição',
    body: 'Você não vai mais receber e-mails de novidades ou lembretes de {brand}.',
    note: 'Isso só interrompe os e-mails promocionais. Avisos da sua conta continuam chegando.',
  },
};

const ERROR_COPY: Record<UnsubscribeLocale, { title: string; heading: string; body: string }> = {
  en: {
    title: 'Invalid link · {brand}',
    heading: 'This unsubscribe link is invalid',
    body: 'The link may be incomplete or expired. Reply to any {brand} email and we’ll remove you.',
  },
  'es-AR': {
    title: 'Enlace inválido · {brand}',
    heading: 'Este enlace para darte de baja no es válido',
    body: 'Puede estar incompleto o vencido. Respondé cualquier correo de {brand} y te damos de baja.',
  },
  'pt-BR': {
    title: 'Link inválido · {brand}',
    heading: 'Este link de cancelamento não é válido',
    body: 'Ele pode estar incompleto ou expirado. Responda a qualquer e-mail de {brand} e cancelamos para você.',
  },
};

/** Fill `{brand}` in every string of a copy block. */
function withBrand<T extends object>(copy: T, brand: string): T {
  return Object.fromEntries(
    Object.entries(copy).map(([k, v]) => [k, String(v).replaceAll('{brand}', brand)]),
  ) as T;
}

async function brandName(): Promise<string> {
  const name = await getSetting('PRODUCT_NAME').catch(() => undefined);
  return name?.trim() || 'Realtor';
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shell(locale: UnsubscribeLocale, title: string, inner: string): string {
  const lang = locale === 'es-AR' ? 'es' : locale === 'pt-BR' ? 'pt' : 'en';
  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>${escapeHtml(title)}</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background:#1F1300; color:#1F1300; margin:0; }
      .card { max-width: 520px; margin: 12vh auto; background:#fff; border-radius:16px; padding:32px 28px; box-shadow:0 8px 40px rgba(0,0,0,.25); }
      h1 { margin:0 0 12px; font-size:22px; }
      p { color:#444; line-height:1.55; margin:0 0 12px; }
      .note { color:#999; font-size:13px; margin-top:16px; }
      button { background:#FFAA1A; color:#1F1300; border:none; border-radius:8px; padding:12px 20px; font-size:15px; font-weight:600; cursor:pointer; }
      button:hover { filter: brightness(0.96); }
    </style>
  </head>
  <body>
    <div class="card">${inner}</div>
  </body>
</html>`;
}

// The confirm page embeds a POST form that re-sends the token. The action keeps
// the token in the query string (the route reads it from there for both verbs);
// the form carries no body, so the bot-driven one-click POST and this human
// submit hit the same handler.
function confirmPage(locale: UnsubscribeLocale, token: string, brand: string): string {
  const c = withBrand(CONFIRM_COPY[locale] ?? CONFIRM_COPY['es-AR'], brand);
  const action = `/api/email/unsubscribe?token=${encodeURIComponent(token)}`;
  const inner = `
    <h1>${escapeHtml(c.heading)}</h1>
    <p>${escapeHtml(c.body)}</p>
    <form method="POST" action="${escapeHtml(action)}">
      <button type="submit">${escapeHtml(c.button)}</button>
    </form>
    <p class="note">${escapeHtml(c.note)}</p>`;
  return shell(locale, c.title, inner);
}

function confirmedPage(locale: UnsubscribeLocale, brand: string): string {
  const c = withBrand(CONFIRMED_COPY[locale] ?? CONFIRMED_COPY['es-AR'], brand);
  const inner = `
    <h1>${escapeHtml(c.heading)}</h1>
    <p>${escapeHtml(c.body)}</p>
    <p class="note">${escapeHtml(c.note)}</p>`;
  return shell(locale, c.title, inner);
}

function errorPage(locale: UnsubscribeLocale, brand: string): string {
  const c = withBrand(ERROR_COPY[locale] ?? ERROR_COPY['es-AR'], brand);
  const inner = `
    <h1>${escapeHtml(c.heading)}</h1>
    <p>${escapeHtml(c.body)}</p>`;
  return shell(locale, c.title, inner);
}

function htmlResponse(html: string, status: number): NextResponse {
  return new NextResponse(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
