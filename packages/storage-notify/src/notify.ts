import { env } from './env';
import {
  __emailResetForTests,
  EmailSendError,
  sendEmail,
  type EmailMessage,
  type EmailProvider,
  type EmailSendResult,
} from './email';
import {
  unsubscribeUrl,
  type UnsubscribeLocale,
} from './email-unsubscribe';
import { sanitizeVideoError, type VideoErrorBucket } from './sanitize-video-error';
import {
  EMAIL_BUTTON_STYLE,
  EMAIL_H1_STYLE,
  EMAIL_P_STYLE,
  emailShell,
} from './email-shell';

// Test-only seam: resets cached email transports (SMTP/Resend) between tests.
function _resetForTests(): void {
  __emailResetForTests();
}
export { _resetForTests as __notifyResetForTests };

/** Why a send was skipped without an error (vs. a successful or thrown send). */
export type NotifySkipReason = 'no_client' | 'no_postal_address';

export interface NotifyResult {
  sent: boolean;
  skipped?: NotifySkipReason;
  /** `log` means the message was only printed on the server. */
  provider?: EmailProvider;
}

export { EmailSendError as NotifyError };

const DEFAULT_BRAND = 'Realtor';

/** "Hola Ana," or, when the agent has no display name yet, just "Hola,". */
export function greet(hello: string, name: string): string {
  const known = name.trim();
  return known && known !== 'there' ? `${hello} ${known},` : `${hello},`;
}


/** How to speak of a buyer or a listing whose name we do not have. */
const UNKNOWN_BUYER = {
  en: { start: 'A buyer', middle: 'a buyer' },
  'es-AR': { start: 'Un comprador', middle: 'un comprador' },
  'pt-BR': { start: 'Um comprador', middle: 'um comprador' },
} as const;
const UNKNOWN_LISTING = {
  en: 'one of your listings',
  'es-AR': 'una de tus propiedades',
  'pt-BR': 'um dos seus imóveis',
} as const;

/** The web chat stores "Buyer" for someone who gave a phone but no name. */
function buyerWords(
  name: string | null | undefined,
  locale: keyof typeof UNKNOWN_BUYER,
): { start: string; middle: string } {
  const known = name?.trim();
  return known && known !== 'Buyer'
    ? { start: known, middle: known }
    : UNKNOWN_BUYER[locale];
}

/** Live PRODUCT_NAME (DB → env → default), so white-labelled instances sign their own mail. */
export async function emailBrand(): Promise<string> {
  const fetcher = (
    globalThis as {
      __reeltorGetSettings__?: (
        keys: readonly string[],
      ) => Promise<Record<string, string | undefined>>;
    }
  ).__reeltorGetSettings__;
  const live =
    typeof fetcher === 'function'
      ? await fetcher(['PRODUCT_NAME']).catch(() => null)
      : null;
  return (
    live?.PRODUCT_NAME?.trim() || process.env.PRODUCT_NAME?.trim() || DEFAULT_BRAND
  );
}

/**
 * Swap the default brand for the instance's own in a copy table. Function
 * entries are rendered with placeholders first, so a recipient, buyer or
 * address that happens to contain "Realtor" is never rewritten.
 */
function brandCopy<T>(copy: T, brand: string | undefined): T {
  if (!brand || brand === DEFAULT_BRAND) return copy;
  if (typeof copy === 'string') {
    return copy.split(DEFAULT_BRAND).join(brand) as T;
  }
  if (typeof copy === 'function') {
    const render = copy as unknown as (...args: unknown[]) => string;
    return ((...args: unknown[]) =>
      render(...args.map((arg, i) => (arg ? `\u0000${i}\u0000` : arg)))
        .split(DEFAULT_BRAND)
        .join(brand)
        .replace(/\u0000(\d+)\u0000/g, (_m, i) => String(args[Number(i)]))) as T;
  }
  if (Array.isArray(copy)) return copy.map((c) => brandCopy(c, brand)) as T;
  if (copy && typeof copy === 'object') {
    return Object.fromEntries(
      Object.entries(copy).map(([key, value]) => [key, brandCopy(value, brand)]),
    ) as T;
  }
  return copy;
}

async function sendViaTransport(payload: EmailMessage): Promise<NotifyResult> {
  const result = await sendEmail(payload);
  if (result.sent) return { sent: true, provider: result.provider };
  return {
    sent: false,
    skipped:
      result.skipped === 'no_postal_address'
        ? 'no_postal_address'
        : 'no_client',
  };
}

// Build an absolute in-app link. `path` is a locale-less in-app path such as
// '/app/onboarding'. When the recipient's locale is known we prefix it so the
// link resolves directly to the `[locale]/app/*` route in their language;
// when it's unknown we emit the bare path and let the web middleware back-fill
// the locale from the NEXT_LOCALE cookie (the user's actual current language).
// A locale-less link is NEVER left to hit the routes directly — that 404s,
// which is the bug this whole change fixes. Locale values mirror
// @reeltor/i18n; inlined to keep this package framework-free.
export function appLink(
  base: string,
  locale: string | null | undefined,
  path: string,
): string {
  if (locale === 'en' || locale === 'es-AR' || locale === 'pt-BR') {
    return `${base}/${locale}${path}`;
  }
  return `${base}${path}`;
}

/**
 * Where the agent of a visit deals with it. Not the buyer's thread: in a team
 * that can be a teammate's, and closed to them.
 */
export function viewingLink(
  base: string,
  locale: string | null | undefined,
  startAt: Date,
): string {
  return appLink(base, locale, `/app/agenda?anchor=${startAt.toISOString()}`);
}

// ───────────────────────────────────────────────────────────────────────────────
// Magic-link sign-in email (first touchpoint)
//
// NextAuth's Resend provider, given only {apiKey, from}, falls through to the
// @auth/core DEFAULT template: subject `Sign in to ${host}`, an English-only
// body, a generic blue button, and — worst of all — it interpolates the raw
// infra host (e.g. `example.com`) into the subject and heading. To a
// trust-sensitive agent in a Spanish-default market, an unfamiliar
// raw infra host reads like phishing. We override sendVerificationRequest in
// apps/web/src/auth.ts to call sendAuthMagicLinkEmail, which renders a branded,
// localized email that NEVER surfaces the raw host.
//
// Locale type/normalizeLocale live further down (CelebrationLocale); this map
// uses the same three keys. es-AR is voseo (tocá/entrá/podés), never tuteo.
// ───────────────────────────────────────────────────────────────────────────────

interface SignInCopy {
  subject: string;
  heading: string;
  body: string;
  cta: string;
  hint: string;
}

const SIGN_IN_COPY: Record<'en' | 'es-AR' | 'pt-BR', SignInCopy> = {
  en: {
    subject: 'Your sign-in link for Realtor',
    heading: 'Sign in to Realtor',
    body: 'Tap the button to sign in. The link expires shortly and only works once.',
    cta: 'Sign in',
    hint: "If the button doesn't work, paste this link:",
  },
  'es-AR': {
    subject: 'Tu enlace para entrar a Realtor',
    heading: 'Entrá a Realtor',
    body: 'Tocá el botón para entrar. El enlace vence en unos minutos y solo funciona una vez.',
    cta: 'Entrar',
    hint: 'Si el botón no funciona, pegá este enlace:',
  },
  'pt-BR': {
    subject: 'Seu link de acesso à Realtor',
    heading: 'Acesse a Realtor',
    body: 'Toque no botão para entrar. O link expira em alguns minutos e só funciona uma vez.',
    cta: 'Entrar',
    hint: 'Se o botão não funcionar, cole este link:',
  },
};

export interface SignInLinkEmail {
  /** Instance product name shown in the copy; defaults to the stock brand. */
  brand?: string;
  to: string;
  url: string;
  locale?: string | null;
}

/**
 * Build the locale-aware {subject, html, text} for the magic-link sign-in
 * email. The heading is the BRAND name "Realtor" — we never interpolate the
 * raw URL host into the subject/heading/body the way the @auth/core default
 * template does. The magic-link URL is the CTA target and is also spelled out
 * in the plain-text fallback. Exported so unit tests can assert the rendered
 * output without mocking the Resend client.
 */
export function buildSignInLinkEmail(opts: SignInLinkEmail): {
  subject: string;
  html: string;
  text: string;
} {
  const copy = brandCopy(SIGN_IN_COPY[normalizeLocale(opts.locale)], opts.brand);
  const url = opts.url;
  // Defense-in-depth: URLSearchParams already encodes the token/email today,
  // but escape the url for the HTML body so it can never break out of the href
  // attribute or inject markup (matches every other URL-bearing builder). The
  // plain-text fallback keeps the raw url.
  const safeUrl = escapeHtml(url);
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.heading}</h1>
        <p style="${EMAIL_P_STYLE}">${copy.body}</p>
        <p>
          <a href="${safeUrl}" style="${EMAIL_BUTTON_STYLE}">${copy.cta}</a>
        </p>
        <p style="color:#999;font-size:12px;">${copy.hint} ${safeUrl}</p>
    `, opts.brand);
  const text = `${copy.heading}\n\n${copy.body}\n\n${copy.cta}:\n${url}`;
  return { subject: copy.subject, html, text };
}

export type MarketingReminderLocale = 'en' | 'es-AR' | 'pt-BR';

export interface MarketingPostReminderEmail {
  /** Instance product name shown in the copy; defaults to the stock brand. */
  brand?: string;
  to: string;
  locale: MarketingReminderLocale;
  postLabel: string;
  marketingHref: string;
}

const MARKETING_POST_REMINDER_COPY: Record<
  MarketingReminderLocale,
  {
    subject: string;
    body: (postLabel: string) => string;
    cta: string;
    hint: string;
  }
> = {
  en: {
    subject: 'Marketing post ready to publish',
    body: (postLabel) =>
      `Your marketing post "${postLabel}" is scheduled and ready to publish.`,
    cta: 'Open post',
    hint: "If the button doesn't work, paste this link:",
  },
  'es-AR': {
    subject: 'Tu post de marketing está listo para publicar',
    body: (postLabel) =>
      `Tu post "${postLabel}" está programado y listo para publicar.`,
    cta: 'Abrir post',
    hint: 'Si el botón no funciona, pegá este enlace:',
  },
  'pt-BR': {
    subject: 'Seu post de marketing está pronto para publicar',
    body: (postLabel) =>
      `Seu post "${postLabel}" está agendado e pronto para publicar.`,
    cta: 'Abrir post',
    hint: 'Se o botão não funcionar, cole este link:',
  },
};

export function buildMarketingPostReminderEmail(
  opts: MarketingPostReminderEmail,
): { subject: string; html: string; text: string } {
  const copy = brandCopy(MARKETING_POST_REMINDER_COPY[opts.locale], opts.brand);
  const safeHref = escapeHtml(opts.marketingHref);
  const body = escapeHtml(copy.body(opts.postLabel));
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.subject}</h1>
        <p style="${EMAIL_P_STYLE}">${body}</p>
        <p>
          <a href="${safeHref}" style="${EMAIL_BUTTON_STYLE}">${copy.cta}</a>
        </p>
        <p style="color:#999;font-size:12px;">${copy.hint} ${safeHref}</p>
    `, opts.brand);
  return { subject: copy.subject, html, text: htmlToText(html) };
}

export async function notifyMarketingPostReminder(
  opts: MarketingPostReminderEmail,
): Promise<NotifyResult> {
  const { subject, html, text } = buildMarketingPostReminderEmail({
    ...opts,
    brand: await emailBrand(),
  });
  return sendViaTransport({
    to: opts.to,
    subject,
    html,
    text,
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// Team invitation email (Teams v2 · Tier 1 · Feature 2)
//
// Fires when a manager invites someone to a brokerage. Emails the invitee a
// join link so they don't depend on the manager pasting the clipboard link.
// Best-effort at the call site: the manual copy-link path stays the fallback,
// so a send failure NEVER fails the invite. Transactional (an invite is a
// direct 1:1 message the recipient asked for by being invited), so it carries
// NO compliance/unsubscribe footer. Locale copy is inline like the rest of this
// file; es-AR is voseo (entrá/tocá). No em/en dashes in any copy.
// ───────────────────────────────────────────────────────────────────────────────

export interface InvitationEmail {
  /** Instance product name shown in the copy; defaults to the stock brand. */
  brand?: string;
  to: string;
  orgName: string;
  /** Display name of the manager who sent the invite; falls back per-locale. */
  inviterName?: string | null;
  role: 'manager' | 'agent' | 'viewer';
  joinUrl: string;
  locale?: string | null;
}

interface InvitationCopy {
  subject: (orgName: string) => string;
  // "{inviter} invited you to join {orgName} on Realtor" (inviter+orgName escaped).
  body: (inviter: string, orgName: string) => string;
  // "Role: {role}" line; role label is localized via roleLabel.
  roleLine: (roleLabel: string) => string;
  roleLabel: Record<'manager' | 'agent' | 'viewer', string>;
  cta: string;
  hint: string;
  expiryNote: string;
  fallbackInviter: string;
}

const INVITATION_COPY: Record<'en' | 'es-AR' | 'pt-BR', InvitationCopy> = {
  en: {
    subject: (orgName) => `You're invited to join ${orgName} on Realtor`,
    body: (inviter, orgName) =>
      `<strong>${inviter}</strong> invited you to join <strong>${orgName}</strong> on Realtor.`,
    roleLine: (roleLabel) => `Your role will be <strong>${roleLabel}</strong>.`,
    roleLabel: { manager: 'Manager', agent: 'Agent', viewer: 'Viewer' },
    cta: 'Join the team',
    hint: "If the button doesn't work, paste this link:",
    expiryNote: 'This invite may expire, so join soon.',
    fallbackInviter: 'A manager',
  },
  'es-AR': {
    subject: (orgName) => `Te invitaron a unirte a ${orgName} en Realtor`,
    body: (inviter, orgName) =>
      `<strong>${inviter}</strong> te invitó a unirte a <strong>${orgName}</strong> en Realtor.`,
    roleLine: (roleLabel) => `Tu rol va a ser <strong>${roleLabel}</strong>.`,
    roleLabel: { manager: 'Manager', agent: 'Agente', viewer: 'Observador' },
    cta: 'Unirme al equipo',
    hint: 'Si el botón no funciona, pegá este enlace:',
    expiryNote: 'Esta invitación puede vencer, así que unite pronto.',
    fallbackInviter: 'Un manager',
  },
  'pt-BR': {
    // I18N-01 product glossary: Gestor / Corretor / Equipe. Never Gerente,
    // Agente, Observador, or "Entrar no time".
    subject: (orgName) => `Você foi convidado para entrar em ${orgName} na Realtor`,
    body: (inviter, orgName) =>
      `<strong>${inviter}</strong> convidou você para entrar em <strong>${orgName}</strong> na Realtor.`,
    roleLine: (roleLabel) => `Sua função será <strong>${roleLabel}</strong>.`,
    roleLabel: {
      manager: 'Gestor',
      agent: 'Corretor',
      viewer: 'Somente leitura',
    },
    cta: 'Entrar na equipe',
    hint: 'Se o botão não funcionar, cole este link:',
    expiryNote: 'Este convite pode expirar, então entre logo.',
    fallbackInviter: 'Um gestor',
  },
};

/**
 * Build the locale-aware {subject, html, text} for the team-invitation email.
 * Exported so unit tests can assert the rendered output without mocking Resend.
 * orgName + inviterName are org/user-controlled, so both are HTML-escaped; the
 * joinUrl is escaped for the HTML body and kept raw in the plain-text part.
 */
export function buildInvitationEmail(opts: InvitationEmail): {
  subject: string;
  html: string;
  text: string;
} {
  const copy = brandCopy(INVITATION_COPY[normalizeLocale(opts.locale)], opts.brand);
  const orgName = opts.orgName.trim() || opts.brand || DEFAULT_BRAND;
  const inviter = (opts.inviterName ?? '').trim() || copy.fallbackInviter;
  const safeOrg = escapeHtml(orgName);
  const safeInviter = escapeHtml(inviter);
  const safeUrl = escapeHtml(opts.joinUrl);
  const roleLabel = copy.roleLabel[opts.role];
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.subject(safeOrg)}</h1>
        <p style="${EMAIL_P_STYLE}">${copy.body(safeInviter, safeOrg)}</p>
        <p style="${EMAIL_P_STYLE}">${copy.roleLine(roleLabel)}</p>
        <p>
          <a href="${safeUrl}" style="${EMAIL_BUTTON_STYLE}">${copy.cta}</a>
        </p>
        <p style="color:#999;font-size:12px;">${copy.hint} ${safeUrl}</p>
        <p style="color:#999;font-size:12px;">${copy.expiryNote}</p>
    `, opts.brand);
  return { subject: copy.subject(orgName), html, text: htmlToText(html) };
}

export async function notifyInvitation(
  opts: InvitationEmail,
): Promise<NotifyResult> {
  const { subject, html, text } = buildInvitationEmail({
    ...opts,
    brand: await emailBrand(),
  });
  return sendViaTransport({
    to: opts.to,
    subject,
    html,
    text,
  });
}

export interface ReadyEmail {
  to: string;
  address: string;
  videoId: string;
  appUrl?: string;
  locale?: string | null;
  /**
   * True when the agent picked a background track but it couldn't be loaded
   * (R2 blip / corrupt track), so the video shipped without it. Surfaces a
   * one-line notice in the email instead of degrading silently.
   */
  musicOmitted?: boolean;
}

// Locale-aware copy for the video-ready email. Mirrors the localized notifiers
// further down (CelebrationLocale / normalizeLocale, both declared below — the
// type is hoisted and normalizeLocale is a hoisted function declaration). The
// address is interpolated by the caller. es-AR is voseo.
const VIDEO_READY_COPY: Record<'en' | 'es-AR' | 'pt-BR', {
  subject: (address: string) => string;
  heading: string;
  body: (address: string) => string;
  cta: string;
  hint: string;
  musicNote: string;
}> = {
  en: {
    subject: (address) => `Your video for ${address} is ready`,
    heading: 'Your video is ready',
    body: (address) =>
      `Realtor finished rendering your video for <strong>${address}</strong>.`,
    cta: 'Watch it',
    hint: "If the button doesn't work, paste this link:",
    musicNote:
      'Heads up: we couldn’t add your chosen background track this time, so the video has none. Re-render to try again.',
  },
  'es-AR': {
    subject: (address) => `Tu video de ${address} ya está listo`,
    heading: 'Tu video está listo',
    body: (address) =>
      `Realtor terminó de renderizar tu video de <strong>${address}</strong>.`,
    cta: 'Verlo',
    hint: 'Si el botón no funciona, pegá este link:',
    musicNote:
      'Aviso: esta vez no pudimos agregar la música que elegiste, así que el video va sin música. Volvé a generarlo para reintentar.',
  },
  'pt-BR': {
    subject: (address) => `Seu vídeo de ${address} está pronto`,
    heading: 'Seu vídeo está pronto',
    body: (address) =>
      `A Realtor terminou de renderizar seu vídeo de <strong>${address}</strong>.`,
    cta: 'Assistir',
    hint: 'Se o botão não funcionar, cole este link:',
    musicNote:
      'Aviso: desta vez não conseguimos adicionar a trilha que você escolheu, então o vídeo ficou sem música. Gere novamente para tentar de novo.',
  },
};

export async function notifyVideoReady(opts: ReadyEmail): Promise<NotifyResult> {
  const brand = await emailBrand();
  const copy = brandCopy(VIDEO_READY_COPY[normalizeLocale(opts.locale)], brand);
  const url = appLink(
    opts.appUrl ?? env.APP_URL,
    opts.locale,
    `/app/videos/${opts.videoId}`,
  );
  const musicNoteHtml = opts.musicOmitted
    ? `<p style="color:#9a6a00;font-size:13px;background:#fff7e6;border-radius:8px;padding:10px 12px;">${copy.musicNote}</p>`
    : '';
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.heading}</h1>
        <p style="${EMAIL_P_STYLE}">${copy.body(escapeHtml(opts.address))}</p>
        ${musicNoteHtml}
        <p>
          <a href="${url}" style="${EMAIL_BUTTON_STYLE}">${copy.cta}</a>
        </p>
        <p style="color:#999;font-size:12px;">${copy.hint} ${url}</p>
    `, brand);
  return sendViaTransport({
    to: opts.to,
    subject: copy.subject(opts.address),
    html,
    text: htmlToText(html),
  });
}

export interface FailedEmail {
  to: string;
  address: string;
  videoId: string;
  /**
   * The SANITIZED failure bucket — NOT raw error text. The caller
   * (process-video) passes sanitizeVideoError(message); the raw stderr / temp
   * paths stay in the DB error column + Sentry only. We accept a loose string
   * for forward-compat and bucket anything unrecognized to the generic copy.
   */
  reason: VideoErrorBucket | string;
  appUrl?: string;
  locale?: string | null;
}

// Localized one-liner per failure bucket. We render THIS instead of dumping the
// raw thrown message — for assemble failures that message is up to 20 lines of
// ffmpeg stderr with /tmp/reeltor-asm-… paths and codec internals; for upload
// failures it's the raw R2/OpenRouter body. The agent should see a calm,
// actionable sentence, not an internal stack dump. es-AR voseo.
const VIDEO_FAILED_REASON_COPY: Record<
  'en' | 'es-AR' | 'pt-BR',
  Record<VideoErrorBucket, string>
> = {
  en: {
    capacity: 'The video engine was at capacity. Try again in a few minutes.',
    upload:
      'We rendered your video but couldn’t save it to storage. Check the storage settings and try again.',
    assemble: 'A rendering step failed. Try generating it again.',
    timeout: 'The render timed out. Try again in a few minutes.',
    unknown: 'Something went wrong during the render. Try generating it again.',
  },
  'es-AR': {
    capacity: 'El motor de video estaba saturado. Probá de nuevo en unos minutos.',
    upload:
      'Renderizamos tu video pero no pudimos guardarlo. Revisá la configuración de almacenamiento y probá de nuevo.',
    assemble: 'Falló un paso del renderizado. Probá generarlo de nuevo.',
    timeout: 'El renderizado tardó demasiado. Probá de nuevo en unos minutos.',
    unknown: 'Algo salió mal durante el renderizado. Probá generarlo de nuevo.',
  },
  'pt-BR': {
    capacity: 'O motor de vídeo estava sobrecarregado. Tente de novo em alguns minutos.',
    upload:
      'Renderizamos seu vídeo, mas não conseguimos salvá-lo. Verifique as configurações de armazenamento e tente de novo.',
    assemble: 'Uma etapa da renderização falhou. Tente gerar de novo.',
    timeout: 'A renderização demorou demais. Tente de novo em alguns minutos.',
    unknown: 'Algo deu errado durante a renderização. Tente gerar de novo.',
  },
};

// Locale-aware copy for the video-failed email. es-AR voseo.
const VIDEO_FAILED_COPY: Record<'en' | 'es-AR' | 'pt-BR', {
  subject: (address: string) => string;
  heading: string;
  body: (address: string) => string;
  detailsLabel: string;
}> = {
  en: {
    subject: (address) => `Realtor: we couldn't finish your ${address} video`,
    heading: "We couldn't finish your video",
    body: (address) =>
      `Something went wrong rendering <strong>${address}</strong>:`,
    detailsLabel: 'View details',
  },
  'es-AR': {
    subject: (address) =>
      `Realtor: no pudimos terminar tu video de ${address}`,
    heading: 'No pudimos terminar tu video',
    body: (address) =>
      `Algo salió mal al renderizar <strong>${address}</strong>:`,
    detailsLabel: 'Ver detalles',
  },
  'pt-BR': {
    subject: (address) =>
      `Realtor: não conseguimos terminar seu vídeo de ${address}`,
    heading: 'Não conseguimos terminar seu vídeo',
    body: (address) =>
      `Algo deu errado ao renderizar <strong>${address}</strong>:`,
    detailsLabel: 'Ver detalhes',
  },
};

/** Narrow a loose reason string to a known bucket, bucketing raw error text. */
function reasonBucket(reason: string): VideoErrorBucket {
  return reason === 'capacity' ||
    reason === 'upload' ||
    reason === 'assemble' ||
    reason === 'timeout' ||
    reason === 'unknown'
    ? reason
    : sanitizeVideoError(reason);
}

export async function notifyVideoFailed(opts: FailedEmail): Promise<NotifyResult> {
  const locale = normalizeLocale(opts.locale);
  const brand = await emailBrand();
  const copy = brandCopy(VIDEO_FAILED_COPY[locale], brand);
  const bucket = reasonBucket(opts.reason);
  // Render the localized bucket line, escaped. The value is a known-safe
  // constant today, but escapeHtml here is a belt-and-suspenders guard so no
  // future/loose server string can ever mangle the HTML or plain-text body.
  const reasonLine = escapeHtml(VIDEO_FAILED_REASON_COPY[locale][bucket]);
  const url = appLink(
    opts.appUrl ?? env.APP_URL,
    opts.locale,
    `/app/videos/${opts.videoId}`,
  );
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.heading}</h1>
        <p style="${EMAIL_P_STYLE}">${copy.body(escapeHtml(opts.address))}</p>
        <p style="color:#444;background:#f6f6f6;padding:10px;border-radius:6px;">${reasonLine}</p>
        <p><a href="${url}">${copy.detailsLabel}</a></p>
    `, brand);
  return sendViaTransport({
    to: opts.to,
    subject: copy.subject(opts.address),
    html,
    text: htmlToText(html),
  });
}

// ----------------------------------------------------------------------------
// notifyLeadArrived — Track 03 (lead-arrived email)
//
// Fires after a buyer submits the public contact form on /u/<slug> or
// /u/<slug>/listings/<slug>. Lets the agent see the lead immediately instead
// of waiting until their next dashboard visit.
//
// Locale-aware via inline string maps. We deliberately do NOT import
// next-intl here — this package must stay framework-free so the worker can
// import it without dragging Next runtime into the queue process.
// ----------------------------------------------------------------------------

export type LeadArrivedLocale = 'en' | 'es-AR' | 'pt-BR';

export interface LeadArrivedEmail {
  /** Instance product name shown in the copy; defaults to the stock brand. */
  brand?: string;
  to: string;
  agentDisplayName: string;
  agentLocale: LeadArrivedLocale;
  buyerName: string;
  bodyPreview: string;
  threadHref: string;
}

interface LeadArrivedStrings {
  subject: (buyerName: string) => string;
  greeting: (agentDisplayName: string) => string;
  intro: (buyerName: string) => string;
  cta: string;
  fallbackLinkLabel: string;
  signature: string;
}

const LEAD_ARRIVED_STRINGS: Record<LeadArrivedLocale, LeadArrivedStrings> = {
  en: {
    subject: (buyerName) => `New lead from ${buyerName} on Realtor`,
    greeting: (agentDisplayName) => greet('Hi', agentDisplayName),
    intro: (buyerName) =>
      `<strong>${buyerName}</strong> just reached out to you. Here's what they said:`,
    cta: 'Open the conversation',
    fallbackLinkLabel: "If the button doesn't work, paste this link:",
    signature: '— Realtor',
  },
  'es-AR': {
    subject: (buyerName) => `Nueva consulta de ${buyerName} en Realtor`,
    greeting: (agentDisplayName) => greet('Hola', agentDisplayName),
    intro: (buyerName) =>
      `<strong>${buyerName}</strong> te acaba de escribir. Esto es lo que te dijo:`,
    cta: 'Abrir la conversación',
    fallbackLinkLabel: 'Si el botón no funciona, pegá este enlace:',
    signature: '— Realtor',
  },
  'pt-BR': {
    subject: (buyerName) => `Novo lead de ${buyerName} na Realtor`,
    greeting: (agentDisplayName) => greet('Olá', agentDisplayName),
    intro: (buyerName) =>
      `<strong>${buyerName}</strong> acabou de entrar em contato. Veja o que ele(a) disse:`,
    cta: 'Abrir a conversa',
    fallbackLinkLabel: 'Se o botão não funcionar, cole este link:',
    signature: '— Realtor',
  },
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Derive a plain-text alternative from an already-localized HTML body.
// HTML-only multipart is a spam-filter signal for a new sending domain and
// degrades for plain-text clients/screen readers — so every send carries a
// `text` part built from this. Dependency-free by design.
//
// Anchors are rewritten to "label (href)" BEFORE tags are stripped so the
// CTA URL survives even when it only appears in the href attribute (some
// emails don't spell the link out in visible copy). Block elements become
// newlines, remaining tags are dropped, a few common entities are decoded,
// and runs of blank lines are collapsed.
function htmlToText(html: string): string {
  return html
    .replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>(.*?)<\/a>/gis, (_m, href, label) => {
      const text = label.replace(/<[^>]+>/g, '').trim();
      return text && text !== href ? `${text} (${href})` : href;
    })
    .replace(/<\/(p|div|h[1-6]|li|ol|ul|pre|blockquote|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    // Last, or a typed "&lt;" would turn into "<".
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function trimPreview(raw: string, max = 200): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return collapsed.slice(0, max).trimEnd() + '…';
}

/**
 * Build the locale-aware {subject, html} payload for the lead-arrived email.
 * Exported so unit tests can assert the rendered output without mocking the
 * Resend client.
 */
export function buildLeadArrivedEmail(opts: LeadArrivedEmail): {
  subject: string;
  html: string;
} {
  const strings = brandCopy(
    LEAD_ARRIVED_STRINGS[opts.agentLocale] ?? LEAD_ARRIVED_STRINGS.en,
    opts.brand,
  );
  const buyer = buyerWords(opts.buyerName, normalizeLocale(opts.agentLocale));
  const safeBuyer = escapeHtml(buyer.start);
  const safeAgent = escapeHtml(opts.agentDisplayName);
  const safePreview = escapeHtml(trimPreview(opts.bodyPreview));
  const safeHref = escapeHtml(opts.threadHref);

  const subject = strings.subject(buyer.middle);
  const html = emailShell(`
        <p style="margin: 0 0 12px;">${strings.greeting(safeAgent)}</p>
        <p style="color:#444; margin: 0 0 12px;">${strings.intro(safeBuyer)}</p>
        <blockquote style="margin: 0 0 16px; padding: 12px 14px; background:#f6f6f6; border-left: 3px solid #D6B062; border-radius: 4px; color:#222; white-space: pre-wrap;">${safePreview}</blockquote>
        <p style="margin: 0 0 16px;">
          <a href="${safeHref}" style="${EMAIL_BUTTON_STYLE}">${strings.cta}</a>
        </p>
        <p style="color:#999;font-size:12px;margin: 0 0 8px;">${strings.fallbackLinkLabel} ${safeHref}</p>
        <p style="color:#999;font-size:12px;margin: 0;">${strings.signature}</p>
    `, opts.brand);
  return { subject, html };
}

export async function notifyLeadArrived(opts: LeadArrivedEmail): Promise<NotifyResult> {
  const { subject, html } = buildLeadArrivedEmail({
    ...opts,
    brand: await emailBrand(),
  });
  return sendViaTransport({
    to: opts.to,
    subject,
    html,
    text: htmlToText(html),
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// Out-of-band escalation email (ESC-1 / Decision B)
//
// For same-number agents (work WhatsApp == personal WhatsApp) the escalation
// summary can't be delivered into a dead self-chat. We email it instead, with
// a deep-link to the web inbox.
// ───────────────────────────────────────────────────────────────────────────────

export interface EscalationEmail {
  /** Instance product name shown in the copy; defaults to the stock brand. */
  brand?: string;
  to: string;
  agentDisplayName: string;
  agentLocale: LeadArrivedLocale;
  buyerName: string | null;
  /** What the buyer wrote, and nothing else: it is quoted as their words. */
  said: string | null;
  /** What we have to say about it. Nobody reads a reply to this email. */
  note?: string | null;
  inboxHref: string;
}

interface EscalationStrings {
  subject: string;
  greeting: (agent: string) => string;
  intro: (buyerName: string) => string;
  /** Without their words. */
  waiting: (buyerName: string) => string;
  /** Before a note that is not about a question of theirs. */
  about: (buyerName: string) => string;
  cta: string;
  fallbackLinkLabel: string;
  signature: string;
}

const ESCALATION_STRINGS: Record<LeadArrivedLocale, EscalationStrings> = {
  en: {
    subject: 'A buyer message needs your attention',
    greeting: (agent) => greet('Hi', agent),
    intro: (buyerName) =>
      `<strong>${buyerName}</strong> is waiting on you. Here's what they said:`,
    waiting: (buyerName) =>
      `<strong>${buyerName}</strong> is still waiting for your answer. Open the conversation to write to them.`,
    about: (buyerName) => `About your conversation with <strong>${buyerName}</strong>:`,
    cta: 'Open the conversation',
    fallbackLinkLabel: "If the button doesn't work, paste this link:",
    signature: '— Realtor',
  },
  'es-AR': {
    subject: 'Un comprador necesita tu respuesta',
    greeting: (agent) => greet('Hola', agent),
    intro: (buyerName) =>
      `<strong>${buyerName}</strong> te está esperando. Esto es lo que dijo:`,
    waiting: (buyerName) =>
      `<strong>${buyerName}</strong> todavía espera tu respuesta. Abrí la conversación para escribirle.`,
    about: (buyerName) => `Sobre tu conversación con <strong>${buyerName}</strong>:`,
    cta: 'Abrir la conversación',
    fallbackLinkLabel: 'Si el botón no funciona, pegá este enlace:',
    signature: '— Realtor',
  },
  'pt-BR': {
    subject: 'Um comprador precisa da sua resposta',
    greeting: (agent) => greet('Olá', agent),
    intro: (buyerName) =>
      `<strong>${buyerName}</strong> está esperando você. Veja o que disse:`,
    waiting: (buyerName) =>
      `<strong>${buyerName}</strong> ainda espera a sua resposta. Abra a conversa para escrever.`,
    about: (buyerName) => `Sobre a sua conversa com <strong>${buyerName}</strong>:`,
    cta: 'Abrir a conversa',
    fallbackLinkLabel: 'Se o botão não funcionar, cole este link:',
    signature: '— Realtor',
  },
};

const QUOTE_STYLE =
  'margin: 0 0 16px; padding: 12px 14px; background:#f6f6f6; border-left: 3px solid #D6B062; border-radius: 4px; color:#222; white-space: pre-wrap;';

/** How our messages to buyers end when an answer to them reaches somebody. */
const REPLY_INVITATION = /(?<!\s)\s*(?:Reply here|Respondé acá|Responda aqui)\s.*$/s;

/**
 * Build the locale-aware {subject, html} for the out-of-band escalation email.
 * Exported so unit tests assert output without mocking Resend.
 */
export function buildEscalationEmail(opts: EscalationEmail): {
  subject: string;
  html: string;
} {
  const strings = brandCopy(
    ESCALATION_STRINGS[opts.agentLocale] ?? ESCALATION_STRINGS.en,
    opts.brand,
  );
  const buyer = buyerWords(opts.buyerName, normalizeLocale(opts.agentLocale));
  const safeAgent = escapeHtml(opts.agentDisplayName);
  const said = trimPreview(opts.said ?? '', 600);
  const note = opts.note?.trim() ?? '';
  const intro = said
    ? strings.intro(escapeHtml(buyer.start))
    : note
      ? strings.about(escapeHtml(buyer.middle))
      : strings.waiting(escapeHtml(buyer.start));
  const safeHref = escapeHtml(opts.inboxHref);

  const html = emailShell(`
        <p style="margin: 0 0 12px;">${strings.greeting(safeAgent)}</p>
        <p style="color:#444; margin: 0 0 12px;">${intro}</p>
        ${said ? `<blockquote style="${QUOTE_STYLE}">${escapeHtml(said)}</blockquote>` : ''}
        ${note ? `<p style="color:#444; margin: 0 0 16px; white-space: pre-wrap;">${escapeHtml(note)}</p>` : ''}
        <p style="margin: 0 0 16px;">
          <a href="${safeHref}" style="${EMAIL_BUTTON_STYLE}">${strings.cta}</a>
        </p>
        <p style="color:#999;font-size:12px;margin: 0 0 8px;">${strings.fallbackLinkLabel} ${safeHref}</p>
        <p style="color:#999;font-size:12px;margin: 0;">${strings.signature}</p>
    `, opts.brand);
  return { subject: strings.subject, html };
}

export async function notifyEscalation(opts: EscalationEmail): Promise<NotifyResult> {
  const { subject, html } = buildEscalationEmail({
    ...opts,
    brand: await emailBrand(),
  });
  return sendViaTransport({
    to: opts.to,
    subject,
    html,
    text: htmlToText(html),
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// Viewing-requested email (Phase 8 / Task 18)
//
// Fires when a buyer requests a property viewing (from the public listing page
// or in-chat). Emails the agent with the requested time + a deep-link to the
// inbox where they can approve or decline. Mirrors the escalation email.
// ───────────────────────────────────────────────────────────────────────────────

export interface ViewingRequestedEmail {
  /** Instance product name shown in the copy; defaults to the stock brand. */
  brand?: string;
  to: string;
  agentDisplayName: string;
  agentLocale: LeadArrivedLocale;
  buyerName: string | null;
  whenText: string;
  listingLabel: string | null;
  inboxHref: string;
}

interface ViewingRequestedStrings {
  subject: (listingLabel: string) => string;
  greeting: (agent: string) => string;
  intro: (buyerName: string, whenText: string, listingLabel: string) => string;
  cta: string;
  fallbackLinkLabel: string;
  signature: string;
}

const VIEWING_REQUESTED_STRINGS: Record<
  LeadArrivedLocale,
  ViewingRequestedStrings
> = {
  en: {
    subject: (listingLabel) => `New viewing request — ${listingLabel}`,
    greeting: (agent) => greet('Hi', agent),
    intro: (buyerName, whenText, listingLabel) =>
      `<strong>${buyerName}</strong> requested a viewing of <strong>${listingLabel}</strong> for <strong>${whenText}</strong>. Approve or decline it from your agenda:`,
    cta: 'Review the request',
    fallbackLinkLabel: "If the button doesn't work, paste this link:",
    signature: '— Realtor',
  },
  'es-AR': {
    subject: (listingLabel) => `Nueva solicitud de visita — ${listingLabel}`,
    greeting: (agent) => greet('Hola', agent),
    intro: (buyerName, whenText, listingLabel) =>
      `<strong>${buyerName}</strong> pidió una visita de <strong>${listingLabel}</strong> para <strong>${whenText}</strong>. Aprobala o rechazala desde tu agenda:`,
    cta: 'Revisar la solicitud',
    fallbackLinkLabel: 'Si el botón no funciona, pegá este enlace:',
    signature: '— Realtor',
  },
  'pt-BR': {
    subject: (listingLabel) => `Nova solicitação de visita — ${listingLabel}`,
    greeting: (agent) => greet('Olá', agent),
    intro: (buyerName, whenText, listingLabel) =>
      `<strong>${buyerName}</strong> solicitou uma visita de <strong>${listingLabel}</strong> para <strong>${whenText}</strong>. Aprove ou recuse pela sua agenda:`,
    cta: 'Ver a solicitação',
    fallbackLinkLabel: 'Se o botão não funcionar, cole este link:',
    signature: '— Realtor',
  },
};

/**
 * Build the locale-aware {subject, html} for the viewing-requested email.
 * Exported so unit tests assert output without mocking Resend.
 */
export function buildViewingRequestedEmail(opts: ViewingRequestedEmail): {
  subject: string;
  html: string;
} {
  const strings = brandCopy(
    VIEWING_REQUESTED_STRINGS[opts.agentLocale] ??
    VIEWING_REQUESTED_STRINGS.en,
    opts.brand,
  );
  const locale = normalizeLocale(opts.agentLocale);
  const listingLabel = opts.listingLabel?.trim() || UNKNOWN_LISTING[locale];
  const safeBuyer = escapeHtml(buyerWords(opts.buyerName, locale).start);
  const safeAgent = escapeHtml(opts.agentDisplayName);
  const safeWhen = escapeHtml(opts.whenText);
  const safeListing = escapeHtml(listingLabel);
  const safeHref = escapeHtml(opts.inboxHref);

  const subject = strings.subject(listingLabel);
  const html = emailShell(`
        <p style="margin: 0 0 12px;">${strings.greeting(safeAgent)}</p>
        <p style="color:#444; margin: 0 0 16px;">${strings.intro(safeBuyer, safeWhen, safeListing)}</p>
        <p style="margin: 0 0 16px;">
          <a href="${safeHref}" style="${EMAIL_BUTTON_STYLE}">${strings.cta}</a>
        </p>
        <p style="color:#999;font-size:12px;margin: 0 0 8px;">${strings.fallbackLinkLabel} ${safeHref}</p>
        <p style="color:#999;font-size:12px;margin: 0;">${strings.signature}</p>
    `, opts.brand);
  return { subject, html };
}

/**
 * Something about a visit that the agent was meant to read on WhatsApp:
 *  - `request`: a buyer asked for it
 *  - `reminder`: it is about to start
 *  - `outcome`: it is over and nobody said how it went
 *  - `buyer_not_told`: our message to the buyer about it did not arrive
 */
export type ViewingNoticeKind =
  | 'request'
  | 'reminder'
  | 'outcome'
  | 'buyer_not_told';

export interface ViewingNoticeEmail {
  /** Instance product name shown in the copy; defaults to the stock brand. */
  brand?: string;
  kind: ViewingNoticeKind;
  to: string;
  agentName: string | null;
  locale: string | null;
  timezone: string | null;
  buyerName: string | null;
  listingLabel: string | null;
  startAt: Date;
  /** The button opens the agenda at the visit. */
  appUrl: string;
  /** What the buyer did not get. */
  undelivered?: string | null;
}

interface ViewingNoticeStrings {
  hello: string;
  fallbackLinkLabel: string;
  signature: string;
  kinds: Record<
    Exclude<ViewingNoticeKind, 'request'>,
    {
      subject: (listing: string) => string;
      intro: (buyer: string, listing: string, when: string) => string;
      cta: string;
    }
  >;
}

const VIEWING_NOTICE_STRINGS: Record<LeadArrivedLocale, ViewingNoticeStrings> = {
  en: {
    hello: 'Hi',
    fallbackLinkLabel: "If the button doesn't work, paste this link:",
    signature: '— Realtor',
    kinds: {
      reminder: {
        subject: (listing) => `Your viewing is coming up: ${listing}`,
        intro: (buyer, listing, when) =>
          `You have a viewing with <strong>${buyer}</strong> at <strong>${listing}</strong>: <strong>${when}</strong>.`,
        cta: 'Open the agenda',
      },
      outcome: {
        subject: (listing) => `How did the viewing go? ${listing}`,
        intro: (buyer, listing, when) =>
          `Your viewing with <strong>${buyer}</strong> at <strong>${listing}</strong> (${when}) is over. Record in your agenda whether they came.`,
        cta: 'Record the result',
      },
      buyer_not_told: {
        subject: (listing) => `The buyer did not get your message: ${listing}`,
        intro: (buyer, listing, when) =>
          `We could not deliver this message to <strong>${buyer}</strong> about the viewing at <strong>${listing}</strong> (${when}). Please contact them yourself:`,
        cta: 'Open the agenda',
      },
    },
  },
  'es-AR': {
    hello: 'Hola',
    fallbackLinkLabel: 'Si el botón no funciona, pegá este enlace:',
    signature: '— Realtor',
    kinds: {
      reminder: {
        subject: (listing) => `Se acerca tu visita: ${listing}`,
        intro: (buyer, listing, when) =>
          `Tenés una visita con <strong>${buyer}</strong> en <strong>${listing}</strong>: <strong>${when}</strong>.`,
        cta: 'Abrir la agenda',
      },
      outcome: {
        subject: (listing) => `¿Cómo salió la visita? ${listing}`,
        intro: (buyer, listing, when) =>
          `Ya pasó tu visita con <strong>${buyer}</strong> en <strong>${listing}</strong> (${when}). Anotá en tu agenda si vino.`,
        cta: 'Anotar el resultado',
      },
      buyer_not_told: {
        subject: (listing) => `El comprador no recibió tu mensaje: ${listing}`,
        intro: (buyer, listing, when) =>
          `No pudimos entregarle este mensaje a <strong>${buyer}</strong> sobre la visita en <strong>${listing}</strong> (${when}). Contactalo vos:`,
        cta: 'Abrir la agenda',
      },
    },
  },
  'pt-BR': {
    hello: 'Olá',
    fallbackLinkLabel: 'Se o botão não funcionar, cole este link:',
    signature: '— Realtor',
    kinds: {
      reminder: {
        subject: (listing) => `Sua visita está chegando: ${listing}`,
        intro: (buyer, listing, when) =>
          `Você tem uma visita com <strong>${buyer}</strong> em <strong>${listing}</strong>: <strong>${when}</strong>.`,
        cta: 'Abrir a agenda',
      },
      outcome: {
        subject: (listing) => `Como foi a visita? ${listing}`,
        intro: (buyer, listing, when) =>
          `Sua visita com <strong>${buyer}</strong> em <strong>${listing}</strong> (${when}) já terminou. Registre na agenda se a pessoa compareceu.`,
        cta: 'Registrar o resultado',
      },
      buyer_not_told: {
        subject: (listing) => `O comprador não recebeu sua mensagem: ${listing}`,
        intro: (buyer, listing, when) =>
          `Não conseguimos entregar esta mensagem para <strong>${buyer}</strong> sobre a visita em <strong>${listing}</strong> (${when}). Fale com a pessoa diretamente:`,
        cta: 'Abrir a agenda',
      },
    },
  },
};

/** Exported so unit tests assert output without mocking the transport. */
export function buildViewingNoticeEmail(opts: ViewingNoticeEmail): {
  subject: string;
  html: string;
} {
  const locale: LeadArrivedLocale =
    opts.locale === 'es-AR' || opts.locale === 'pt-BR' ? opts.locale : 'en';
  const strings = brandCopy(VIEWING_NOTICE_STRINGS[locale], opts.brand);
  const buyer = buyerWords(opts.buyerName, locale).middle;
  const listing = opts.listingLabel?.trim() || UNKNOWN_LISTING[locale];
  const when = new Intl.DateTimeFormat(locale, {
    timeZone: opts.timezone ?? 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(opts.startAt);
  const href = viewingLink(opts.appUrl, locale, opts.startAt);
  if (opts.kind === 'request') {
    return buildViewingRequestedEmail({
      brand: opts.brand,
      to: opts.to,
      agentDisplayName: opts.agentName ?? '',
      agentLocale: locale,
      buyerName: opts.buyerName,
      listingLabel: opts.listingLabel,
      whenText: when,
      inboxHref: href,
    });
  }
  const copy = strings.kinds[opts.kind];
  const safeHref = escapeHtml(href);
  const undelivered = opts.undelivered?.replace(REPLY_INVITATION, '');
  const quote = undelivered
    ? `<blockquote style="${QUOTE_STYLE}">${escapeHtml(undelivered)}</blockquote>`
    : '';
  const html = emailShell(
    `
        <p style="margin: 0 0 12px;">${greet(strings.hello, escapeHtml(opts.agentName ?? ''))}</p>
        <p style="color:#444; margin: 0 0 16px;">${copy.intro(escapeHtml(buyer), escapeHtml(listing), escapeHtml(when))}</p>
        ${quote}
        <p style="margin: 0 0 16px;">
          <a href="${safeHref}" style="${EMAIL_BUTTON_STYLE}">${copy.cta}</a>
        </p>
        <p style="color:#999;font-size:12px;margin: 0 0 8px;">${strings.fallbackLinkLabel} ${safeHref}</p>
        <p style="color:#999;font-size:12px;margin: 0;">${strings.signature}</p>
    `,
    opts.brand,
  );
  return { subject: copy.subject(listing), html };
}

export async function notifyViewingNotice(
  opts: ViewingNoticeEmail,
): Promise<NotifyResult> {
  const { subject, html } = buildViewingNoticeEmail({
    ...opts,
    brand: opts.brand ?? (await emailBrand()),
  });
  return sendViaTransport({
    to: opts.to,
    subject,
    html,
    text: htmlToText(html),
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// First-lead celebration (Track 12)
// ───────────────────────────────────────────────────────────────────────────────

export type CelebrationLocale = 'en' | 'es-AR' | 'pt-BR';

interface CelebrationCopy {
  subject: string;
  heading: string;
  body: (buyerName: string) => string;
  ctaLabel: string;
  ctaHint: string;
}

// Locale-aware copy. We intentionally inline strings here (rather than
// pulling from @reeltor/i18n) so the email content stays decoupled from
// the next-intl client/server message catalogues — pipeline modules run
// in worker contexts that don't bootstrap next-intl. The three keys here
// MUST stay in sync with the celebrations.firstLead.* messages used by
// the in-app toast.
const COPY: Record<CelebrationLocale, CelebrationCopy> = {
  en: {
    subject: "You got your first lead on Realtor",
    heading: "Your first lead just landed",
    body: (buyerName) =>
      `<strong>${buyerName}</strong> just reached out through your Realtor page. This is the moment — go reply while you're still top of mind.`,
    ctaLabel: 'Open inbox',
    ctaHint: 'or paste this link',
  },
  'es-AR': {
    subject: 'Tenés tu primer lead en Realtor',
    heading: 'Llegó tu primer lead',
    body: (buyerName) =>
      `<strong>${buyerName}</strong> te escribió por tu página de Realtor. Este es el momento — respondé ahora que estás fresco en su mente.`,
    ctaLabel: 'Abrir bandeja',
    ctaHint: 'o pegá este link',
  },
  'pt-BR': {
    subject: 'Você recebeu seu primeiro lead na Realtor',
    heading: 'Seu primeiro lead chegou',
    body: (buyerName) =>
      `<strong>${buyerName}</strong> entrou em contato pela sua página da Realtor. Esse é o momento — responda agora, enquanto você está fresco na cabeça dela.`,
    ctaLabel: 'Abrir caixa de entrada',
    ctaHint: 'ou cole este link',
  },
};

function normalizeLocale(locale: string | null | undefined): CelebrationLocale {
  if (locale === 'es-AR' || locale === 'pt-BR' || locale === 'en') return locale;
  return 'en';
}

export interface FirstLeadEmail {
  to: string;
  buyerName: string | null;
  locale?: string | null;
  appUrl?: string;
}

/**
 * Send the one-time "you got your first lead" celebration email. The caller
 * must enforce the once-per-user gate (i.e. only invoke this AFTER the
 * `users.first_lead_celebrated_at IS NULL` UPDATE returns a row). Silently
 * no-ops when Resend isn't configured — the in-app toast still fires.
 */
export async function notifyFirstLead(opts: FirstLeadEmail): Promise<NotifyResult> {
  const locale = normalizeLocale(opts.locale);
  const brand = await emailBrand();
  const copy = brandCopy(COPY[locale], brand);
  const url = appLink(opts.appUrl ?? env.APP_URL, locale, '/app/inbox');
  // Buyer name is user-controlled (web-chat capture / promotion). Escape for
  // HTML so a malicious name cannot inject markup into the agent's inbox.
  // Plain-text subject keeps the raw name (email clients treat subjects as text).
  const safeBuyer = escapeHtml(buyerWords(opts.buyerName, locale).start);
  const safeUrl = escapeHtml(url);
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.heading}</h1>
        <p style="${EMAIL_P_STYLE}">${copy.body(safeBuyer)}</p>
        <p>
          <a href="${safeUrl}" style="${EMAIL_BUTTON_STYLE}">${copy.ctaLabel}</a>
        </p>
        <p style="color:#999;font-size:12px;">${copy.ctaHint}: ${safeUrl}</p>
    `, brand);
  return sendViaTransport({
    to: opts.to,
    subject: copy.subject,
    html,
    text: htmlToText(html),
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// Welcome email
// ───────────────────────────────────────────────────────────────────────────────

export interface WelcomeEmail {
  to: string;
  locale?: string;
  appUrl?: string;
}

interface WelcomeCopy {
  subject: string;
  heading: string;
  intro: string;
  steps: [string, string, string];
  ctaLabel: string;
  ctaHint: string;
}

const WELCOME_COPY: Record<CelebrationLocale, WelcomeCopy> = {
  en: {
    subject: 'Welcome to Realtor',
    heading: 'Welcome to Realtor',
    intro: "You're in. Here's how to get started:",
    steps: [
      '<strong>Complete your profile</strong> - set your name, slug, and languages.',
      '<strong>Add your first listing</strong> - fill in the details and upload photos.',
      '<strong>Connect WhatsApp (optional)</strong> - scan the QR code so buyers can also reach you there.',
    ],
    ctaLabel: 'Get started',
    ctaHint: "If the button doesn't work, paste this link",
  },
  'es-AR': {
    subject: 'Bienvenido a Realtor',
    heading: 'Bienvenido a Realtor',
    intro: 'Ya estás adentro. Así arrancás:',
    steps: [
      '<strong>Completá tu perfil</strong> - poné tu nombre, slug e idiomas.',
      '<strong>Agregá tu primera propiedad</strong> - cargá los datos y subí fotos.',
      '<strong>Conectá WhatsApp (opcional)</strong> - escaneá el QR para que los compradores también te escriban por ahí.',
    ],
    ctaLabel: 'Empezar',
    ctaHint: 'Si el botón no funciona, pegá este link',
  },
  'pt-BR': {
    subject: 'Bem-vindo à Realtor',
    heading: 'Bem-vindo à Realtor',
    intro: 'Você tá dentro. Veja como começar:',
    steps: [
      '<strong>Complete seu perfil</strong> - coloque nome, slug e idiomas.',
      '<strong>Adicione seu primeiro imóvel</strong> - preencha os dados e suba as fotos.',
      '<strong>Conecte o WhatsApp (opcional)</strong> - escaneie o QR para que os compradores também falem com você por lá.',
    ],
    ctaLabel: 'Começar',
    ctaHint: 'Se o botão não funcionar, cola esse link',
  },
};

export async function notifyWelcome(opts: WelcomeEmail): Promise<NotifyResult> {
  const brand = await emailBrand();
  const copy = brandCopy(WELCOME_COPY[normalizeLocale(opts.locale)], brand);
  const url = appLink(opts.appUrl ?? env.APP_URL, opts.locale, '/app/onboarding');
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.heading}</h1>
        <p style="${EMAIL_P_STYLE}">${copy.intro}</p>
        <ol style="color:#444; padding-left: 20px;">
          <li style="margin-bottom: 8px;">${copy.steps[0]}</li>
          <li style="margin-bottom: 8px;">${copy.steps[1]}</li>
          <li style="margin-bottom: 8px;">${copy.steps[2]}</li>
        </ol>
        <p>
          <a href="${url}" style="${EMAIL_BUTTON_STYLE}">${copy.ctaLabel}</a>
        </p>
        <p style="color:#999;font-size:12px;">${copy.ctaHint}: ${url}</p>
    `, brand);
  return sendViaTransport({
    to: opts.to,
    subject: copy.subject,
    html,
    text: htmlToText(html),
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// CAN-SPAM / 2024 Gmail-Yahoo bulk-sender compliance footer
//
// PROMOTIONAL email ONLY (the two activation nudges below). Commercial email
// needs (1) a working one-click opt-out and (2) the sender's physical postal
// address; bulk senders also need a List-Unsubscribe header (added on the send
// call). Transactional email (magic link, lead/escalation/viewing alerts,
// video-ready/failed, welcome) is EXEMPT and MUST NOT carry this footer.
//
// Strings are inline (no i18n catalog) like the rest of this file. es-AR is
// voseo ("Para darte de baja…"). The postal-address line renders ONLY when
// BUSINESS_POSTAL_ADDRESS is set — we NEVER fabricate an address. When unset,
// the footer still carries the unsubscribe link + an account-identity line so
// the recipient understands why they received the email.
// ───────────────────────────────────────────────────────────────────────────────

interface ComplianceFooterCopy {
  unsubscribePrefix: string;
  unsubscribeLink: string;
  identity: string;
}

const COMPLIANCE_FOOTER_COPY: Record<CelebrationLocale, ComplianceFooterCopy> = {
  en: {
    unsubscribePrefix: 'Don’t want these?',
    unsubscribeLink: 'Unsubscribe',
    identity:
      'You’re receiving this because you started a Realtor account.',
  },
  'es-AR': {
    unsubscribePrefix: '¿No querés recibir estos correos?',
    unsubscribeLink: 'Para darte de baja, hacé clic acá',
    identity:
      'Recibís este correo porque creaste una cuenta en Realtor.',
  },
  'pt-BR': {
    unsubscribePrefix: 'Não quer mais receber estes e-mails?',
    unsubscribeLink: 'Cancelar inscrição',
    identity:
      'Você está recebendo isto porque criou uma conta na Realtor.',
  },
};

/**
 * Build the localized compliance footer (HTML) appended to PROMOTIONAL nudge
 * emails. `unsubUrl` is the signed one-click GET link. The postal address is
 * rendered only when provided. Exported so unit tests can assert its content.
 */
export function complianceFooterHtml(opts: {
  locale: string | null | undefined;
  unsubUrl: string;
  postalAddress?: string;
  brand?: string;
}): string {
  const copy = brandCopy(
    COMPLIANCE_FOOTER_COPY[normalizeLocale(opts.locale)],
    opts.brand,
  );
  const addressLine = opts.postalAddress
    ? `<p style="color:#999;font-size:11px;margin:6px 0 0;">${escapeHtml(
        opts.postalAddress,
      )}</p>`
    : '';
  return `
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0 12px;" />
      <div style="font-family: system-ui, -apple-system, sans-serif; color:#999; font-size:12px; line-height:1.5;">
        <p style="margin:0 0 4px;">${copy.unsubscribePrefix} <a href="${opts.unsubUrl}" style="color:#999;">${copy.unsubscribeLink}</a>.</p>
        <p style="margin:0;">${copy.identity}</p>
        ${addressLine}
      </div>
    `;
}

// Mailto opt-out fallback referenced in the List-Unsubscribe header alongside
// the signed POST URL. Uses SUPPORT_EMAIL when configured, falling back to a
// safe instance-local address (never a hardcoded commercial domain).
function unsubscribeMailto(): string {
  return (
    process.env.SUPPORT_EMAIL?.trim() ||
    env.SUPPORT_EMAIL?.trim() ||
    'noreply@localhost'
  );
}

/**
 * Build the RFC 8058 List-Unsubscribe + List-Unsubscribe-Post header pair for a
 * promotional send. `postUrl` is the signed one-click endpoint (the SAME route
 * the footer GET link points at — it accepts both GET and POST). Exported for
 * tests.
 */
export function listUnsubscribeHeaders(postUrl: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${postUrl}>, <mailto:${unsubscribeMailto()}?subject=unsubscribe>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

/** Narrow a loose locale string to the token's UnsubscribeLocale (or undefined). */
function localeForToken(
  locale: string | null | undefined,
): UnsubscribeLocale | undefined {
  return locale === 'en' || locale === 'es-AR' || locale === 'pt-BR'
    ? locale
    : undefined;
}

// ───────────────────────────────────────────────────────────────────────────────
// Create-first-video nudge
//
// Sent by an admin to a user who has not generated any video.
// Primary link → /{locale}/app/listings/new.
// ───────────────────────────────────────────────────────────────────────────────

export interface CreateFirstVideoEmail {
  to: string;
  /** users.id of the recipient — required to sign the unsubscribe link. */
  userId: string;
  locale?: string | null;
  appUrl?: string;
}

interface CreateFirstVideoCopy {
  subject: string;
  heading: string;
  body: string;
  ctaLabel: string;
  ctaHint: string;
}

const CREATE_FIRST_VIDEO_COPY: Record<CelebrationLocale, CreateFirstVideoCopy> = {
  en: {
    subject: "Let's make your first listing video",
    heading: 'Your first video is a few photos away',
    body: "You haven't generated a video in Realtor yet. Add a listing, upload a few photos, and the render runs on its own. Let's get you to your first result.",
    ctaLabel: 'Add your first listing',
    ctaHint: 'or paste this link',
  },
  'es-AR': {
    subject: 'Hagamos tu primer video de propiedad',
    heading: 'Tu primer video está a unas fotos de distancia',
    body: 'Todavía no generaste ningún video en Realtor. Agregá una propiedad, subí algunas fotos y el video se arma solo. Vamos a tu primer resultado.',
    ctaLabel: 'Agregar tu primera propiedad',
    ctaHint: 'o pegá este link',
  },
  'pt-BR': {
    subject: 'Vamos fazer seu primeiro vídeo de imóvel',
    heading: 'Seu primeiro vídeo está a algumas fotos de distância',
    body: 'Você ainda não gerou nenhum vídeo na Realtor. Adicione um imóvel, suba algumas fotos e o vídeo é montado sozinho. Vamos ao seu primeiro resultado.',
    ctaLabel: 'Adicionar seu primeiro imóvel',
    ctaHint: 'ou cole este link',
  },
};

export interface CreateFirstVideoRenderOpts {
  /** Instance product name shown in the copy; defaults to the stock brand. */
  brand?: string;
  /** users.id of the recipient — signs the compliance-footer unsubscribe link. */
  userId: string;
  locale?: string | null;
  appUrl: string;
}

/**
 * Build the locale-aware {subject, html} payload for the create-first-video nudge.
 * This is PROMOTIONAL email, so the body carries the CAN-SPAM compliance footer
 * (one-click unsubscribe + optional postal address). Exported so unit tests can
 * assert the rendered output (incl. the footer) without mocking Resend.
 */
export function renderCreateFirstVideo(opts: CreateFirstVideoRenderOpts): {
  subject: string;
  html: string;
} {
  const copy = brandCopy(CREATE_FIRST_VIDEO_COPY[normalizeLocale(opts.locale)], opts.brand);
  const url = appLink(opts.appUrl, opts.locale, '/app/listings/new');
  const footer = complianceFooterHtml({
    locale: opts.locale,
    brand: opts.brand,
    unsubUrl: unsubscribeUrl(opts.appUrl, {
      userId: opts.userId,
      locale: localeForToken(opts.locale),
    }),
    postalAddress: env.BUSINESS_POSTAL_ADDRESS,
  });
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.heading}</h1>
        <p style="${EMAIL_P_STYLE}">${copy.body}</p>
        <p>
          <a href="${url}" style="${EMAIL_BUTTON_STYLE}">${copy.ctaLabel}</a>
        </p>
        <p style="color:#999;font-size:12px;">${copy.ctaHint}: ${url}</p>
        ${footer}
    `, opts.brand);
  return { subject: copy.subject, html };
}

export async function notifyCreateFirstVideo(opts: CreateFirstVideoEmail): Promise<NotifyResult> {
  // CAN-SPAM: promotional mail must show the sender's postal address, so skip
  // the send when none is configured.
  if (!env.BUSINESS_POSTAL_ADDRESS) {
    console.warn(
      '[notify] skipping promotional nudge — BUSINESS_POSTAL_ADDRESS unset (CAN-SPAM)',
    );
    return { sent: false, skipped: 'no_postal_address' };
  }
  const appUrl = opts.appUrl ?? env.APP_URL;
  const { subject, html } = renderCreateFirstVideo({
    userId: opts.userId,
    locale: opts.locale,
    appUrl,
    brand: await emailBrand(),
  });
  return sendViaTransport({
    to: opts.to,
    subject,
    html,
    text: htmlToText(html),
    // RFC 8058 one-click headers — promotional email only.
    headers: listUnsubscribeHeaders(
      unsubscribeUrl(appUrl, {
        userId: opts.userId,
        locale: localeForToken(opts.locale),
      }),
    ),
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// Connect-WhatsApp nudge
//
// Sent by an admin to a user who has never paired a WhatsApp number: their AI
// can't answer a buyer there until one is connected.
// Primary link → /{locale}/app/whatsapp.
// ───────────────────────────────────────────────────────────────────────────────

export interface ConnectWhatsappEmail {
  to: string;
  /** users.id of the recipient — required to sign the unsubscribe link. */
  userId: string;
  locale?: string | null;
  appUrl?: string;
}

interface ConnectWhatsappCopy {
  subject: string;
  heading: string;
  body: string;
  ctaLabel: string;
  ctaHint: string;
}

const CONNECT_WHATSAPP_COPY: Record<CelebrationLocale, ConnectWhatsappCopy> = {
  en: {
    subject: 'One step left — connect WhatsApp so your AI can answer buyers',
    heading: 'Your AI is ready, but it has no line out',
    body: "You haven't connected a WhatsApp number yet, so your AI can't reply to buyers there. It takes about a minute and keeps your own number. Connect it and your AI starts answering 24/7.",
    ctaLabel: 'Connect WhatsApp',
    ctaHint: 'or paste this link',
  },
  'es-AR': {
    subject: 'Falta un paso — conectá WhatsApp para que tu IA responda a los compradores',
    heading: 'Tu IA está lista, pero no tiene línea',
    body: 'Todavía no conectaste un número de WhatsApp, así que tu IA no puede responderles a los compradores por ahí. Tarda un minuto y seguís usando tu propio número. Conectalo y tu IA empieza a responder 24/7.',
    ctaLabel: 'Conectar WhatsApp',
    ctaHint: 'o pegá este link',
  },
  'pt-BR': {
    subject: 'Falta um passo — conecte o WhatsApp para sua IA responder os compradores',
    heading: 'Sua IA está pronta, mas sem linha',
    body: 'Você ainda não conectou um número de WhatsApp, então sua IA não consegue responder aos compradores por lá. Leva cerca de um minuto e você mantém o seu próprio número. Conecte e sua IA passa a responder 24/7.',
    ctaLabel: 'Conectar o WhatsApp',
    ctaHint: 'ou cole este link',
  },
};

export interface ConnectWhatsappRenderOpts {
  /** Instance product name shown in the copy; defaults to the stock brand. */
  brand?: string;
  /** users.id of the recipient — signs the compliance-footer unsubscribe link. */
  userId: string;
  locale?: string | null;
  appUrl: string;
}

/**
 * Build the locale-aware {subject, html} payload for the connect-WhatsApp nudge.
 * PROMOTIONAL email — carries the CAN-SPAM compliance footer (one-click
 * unsubscribe + optional postal address). Exported so unit tests can assert the
 * rendered output (incl. the footer) without mocking Resend.
 */
export function renderConnectWhatsapp(opts: ConnectWhatsappRenderOpts): {
  subject: string;
  html: string;
} {
  const copy = brandCopy(CONNECT_WHATSAPP_COPY[normalizeLocale(opts.locale)], opts.brand);
  const url = appLink(opts.appUrl, opts.locale, '/app/whatsapp');
  const footer = complianceFooterHtml({
    locale: opts.locale,
    brand: opts.brand,
    unsubUrl: unsubscribeUrl(opts.appUrl, {
      userId: opts.userId,
      locale: localeForToken(opts.locale),
    }),
    postalAddress: env.BUSINESS_POSTAL_ADDRESS,
  });
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.heading}</h1>
        <p style="${EMAIL_P_STYLE}">${copy.body}</p>
        <p>
          <a href="${url}" style="${EMAIL_BUTTON_STYLE}">${copy.ctaLabel}</a>
        </p>
        <p style="color:#999;font-size:12px;">${copy.ctaHint}: ${url}</p>
        ${footer}
    `, opts.brand);
  return { subject: copy.subject, html };
}

export async function notifyConnectWhatsapp(opts: ConnectWhatsappEmail): Promise<NotifyResult> {
  // CAN-SPAM: fail closed when no postal address, as in notifyCreateFirstVideo.
  if (!env.BUSINESS_POSTAL_ADDRESS) {
    console.warn(
      '[notify] skipping promotional nudge — BUSINESS_POSTAL_ADDRESS unset (CAN-SPAM)',
    );
    return { sent: false, skipped: 'no_postal_address' };
  }
  const appUrl = opts.appUrl ?? env.APP_URL;
  const { subject, html } = renderConnectWhatsapp({
    userId: opts.userId,
    locale: opts.locale,
    appUrl,
    brand: await emailBrand(),
  });
  return sendViaTransport({
    to: opts.to,
    subject,
    html,
    text: htmlToText(html),
    // RFC 8058 one-click headers — promotional email only.
    headers: listUnsubscribeHeaders(
      unsubscribeUrl(appUrl, {
        userId: opts.userId,
        locale: localeForToken(opts.locale),
      }),
    ),
  });
}

// PIPE-11: agent-facing notice when a URL import / scrape terminal-fails so
// the agent is not stuck polling a forever-pending status alone.
export interface ImportFailedEmail {
  to: string;
  locale?: string | null;
  appUrl?: string;
  sourceUrl?: string | null;
}

const IMPORT_FAILED_COPY: Record<
  CelebrationLocale,
  { subject: string; heading: string; body: (url: string) => string; cta: string }
> = {
  en: {
    subject: 'Listing import failed on Realtor',
    heading: 'We could not finish that import',
    body: (url) =>
      url
        ? `The import for <strong>${url}</strong> failed. Open Realtor to retry or create the listing manually.`
        : 'A listing import failed. Open Realtor to retry or create the listing manually.',
    cta: 'Open listings',
  },
  'es-AR': {
    subject: 'Falló la importación en Realtor',
    heading: 'No pudimos terminar esa importación',
    body: (url) =>
      url
        ? `La importación de <strong>${url}</strong> falló. Abrí Realtor para reintentar o crear el listado a mano.`
        : 'Falló una importación. Abrí Realtor para reintentar o crear el listado a mano.',
    cta: 'Abrir listados',
  },
  'pt-BR': {
    subject: 'Falha na importação no Realtor',
    heading: 'Não conseguimos concluir essa importação',
    body: (url) =>
      url
        ? `A importação de <strong>${url}</strong> falhou. Abra o Realtor para tentar de novo ou criar o anúncio manualmente.`
        : 'Uma importação falhou. Abra o Realtor para tentar de novo ou criar o anúncio manualmente.',
    cta: 'Abrir anúncios',
  },
};

export async function notifyImportFailed(
  opts: ImportFailedEmail,
): Promise<NotifyResult> {
  const locale = normalizeLocale(opts.locale);
  const brand = await emailBrand();
  const copy = brandCopy(IMPORT_FAILED_COPY[locale], brand);
  const url = appLink(opts.appUrl ?? env.APP_URL, locale, '/app/listings/new');
  const safeUrl = escapeHtml(url);
  const html = emailShell(`
        <h1 style="${EMAIL_H1_STYLE}">${copy.heading}</h1>
        <p style="${EMAIL_P_STYLE}">${copy.body(escapeHtml(opts.sourceUrl ?? ''))}</p>
        <p><a href="${safeUrl}" style="${EMAIL_BUTTON_STYLE}">${copy.cta}</a></p>
    `, brand);
  return sendViaTransport({
    to: opts.to,
    subject: copy.subject,
    html,
    text: htmlToText(html),
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// Copy-free transport
//
// The dictionaries above are hand-written and live OUTSIDE packages/i18n, so
// they are covered by neither the key-parity test nor the dash guard. New
// lifecycle mail composes its copy in apps/worker from @reeltor/i18n (which IS
// covered by both) and hands the finished subject + body here. This function
// therefore contains no strings a customer can read except the compliance
// footer, which is already localized above.
// ───────────────────────────────────────────────────────────────────────────────

export interface ComposedEmail {
  to: string;
  /** users.id of the recipient, for the signed unsubscribe token. */
  userId: string;
  locale?: string | null;
  subject: string;
  /** Body HTML WITHOUT the compliance footer. */
  bodyHtml: string;
  /**
   * true  = promotional (win-back). Appends the CAN-SPAM footer, adds the RFC
   *         8058 one-click headers, and FAILS CLOSED when
   *         BUSINESS_POSTAL_ADDRESS is unset.
   * false = transactional (an account the recipient asked us to report on, or
   *         an outage on their own number). No footer, no postal gate.
   */
  promotional: boolean;
  appUrl?: string;
}

export async function sendComposedEmail(opts: ComposedEmail): Promise<NotifyResult> {
  const appUrl = opts.appUrl ?? env.APP_URL;
  if (opts.promotional && !env.BUSINESS_POSTAL_ADDRESS) {
    console.warn(
      '[notify] skipping promotional send: BUSINESS_POSTAL_ADDRESS unset (CAN-SPAM)',
    );
    return { sent: false, skipped: 'no_postal_address' };
  }
  const unsubUrl = unsubscribeUrl(appUrl, {
    userId: opts.userId,
    locale: localeForToken(opts.locale),
  });
  const brand = await emailBrand();
  const html = opts.promotional
    ? emailShell(`${opts.bodyHtml}${complianceFooterHtml(
        {
          locale: opts.locale,
          brand,
          unsubUrl,
          postalAddress: env.BUSINESS_POSTAL_ADDRESS,
        },
      )}`, brand)
    : emailShell(`${opts.bodyHtml}`, brand);
  return sendViaTransport({
    to: opts.to,
    subject: opts.subject,
    html,
    text: htmlToText(html),
    ...(opts.promotional ? { headers: listUnsubscribeHeaders(unsubUrl) } : {}),
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// Cross-package EmailTransport helpers for auth & worker integration
//
// Callers in apps/web (auth.ts) and apps/worker (viewing-request) call these
// instead of importing Resend directly.
// ───────────────────────────────────────────────────────────────────────────────

export interface AuthMagicLinkEmailOptions {
  to: string;
  url: string;
  locale?: string | null;
  from?: string;
  timeoutMs?: number;
}

export async function sendAuthMagicLinkEmail(
  opts: AuthMagicLinkEmailOptions,
): Promise<EmailSendResult> {
  const { subject, html, text } = buildSignInLinkEmail({
    to: opts.to,
    url: opts.url,
    locale: opts.locale,
    brand: await emailBrand(),
  });
  return sendEmail(
    {
      ...(opts.from ? { from: opts.from } : {}),
      to: opts.to,
      subject,
      html,
      text,
    },
    opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : undefined,
  );
}

export interface ViewingRequestEmailOptions extends ViewingRequestedEmail {
  /** When true, sends the localized viewing-cancelled copy instead of new-request copy. */
  cancelled?: boolean;
  /** Optional raw RFC 5545 iCalendar (.ics) text to attach as `viewing.ics`. */
  icsContent?: string;
  /** iCalendar METHOD parameter for the attachment Content-Type header. */
  icsMethod?: 'REQUEST' | 'CANCEL';
  idempotencyKey?: string;
  from?: string;
  timeoutMs?: number;
}

export function buildViewingCancelledEmail(opts: ViewingRequestedEmail): {
  subject: string;
  html: string;
} {
  const locale = normalizeLocale(opts.agentLocale);
  const label = opts.listingLabel?.trim() || UNKNOWN_LISTING[locale];
  const safeAgent = escapeHtml(opts.agentDisplayName);
  const safeBuyer = escapeHtml(buyerWords(opts.buyerName, locale).middle);
  const safeWhen = escapeHtml(opts.whenText);
  const safeLabel = escapeHtml(label);
  const safeHref = escapeHtml(opts.inboxHref);

  if (opts.agentLocale === 'es-AR') {
    return {
      subject: `Visita cancelada: ${label}`,
      html: emailShell(
        `<p style="margin:0 0 12px;">${greet('Hola', safeAgent)}</p>` +
          `<p style="${EMAIL_P_STYLE}">Se canceló la visita de <strong>${safeBuyer}</strong> (${safeWhen}) para <strong>${safeLabel}</strong>.</p>` +
          `<p><a href="${safeHref}" style="${EMAIL_BUTTON_STYLE}">Abrir agenda</a></p>`,
        opts.brand,
      ),
    };
  }
  if (opts.agentLocale === 'pt-BR') {
    return {
      subject: `Visita cancelada: ${label}`,
      html: emailShell(
        `<p style="margin:0 0 12px;">${greet('Olá', safeAgent)}</p>` +
          `<p style="${EMAIL_P_STYLE}">A visita de <strong>${safeBuyer}</strong> (${safeWhen}) para <strong>${safeLabel}</strong> foi cancelada.</p>` +
          `<p><a href="${safeHref}" style="${EMAIL_BUTTON_STYLE}">Abrir agenda</a></p>`,
        opts.brand,
      ),
    };
  }
  return {
    subject: `Viewing cancelled: ${label}`,
    html: emailShell(
      `<p style="margin:0 0 12px;">${greet('Hi', safeAgent)}</p>` +
        `<p style="${EMAIL_P_STYLE}">The viewing with <strong>${safeBuyer}</strong> (${safeWhen}) for <strong>${safeLabel}</strong> was cancelled.</p>` +
        `<p><a href="${safeHref}" style="${EMAIL_BUTTON_STYLE}">Open agenda</a></p>`,
      opts.brand,
    ),
  };
}

export async function sendViewingRequestEmail(
  opts: ViewingRequestEmailOptions,
): Promise<EmailSendResult> {
  const cancel = opts.cancelled === true || opts.icsMethod === 'CANCEL';
  const branded = { ...opts, brand: opts.brand ?? (await emailBrand()) };
  const { subject, html } = cancel
    ? buildViewingCancelledEmail(branded)
    : buildViewingRequestedEmail(branded);
  const method = opts.icsMethod ?? (cancel ? 'CANCEL' : 'REQUEST');
  const attachments = opts.icsContent
    ? [
        {
          filename: 'viewing.ics',
          content: Buffer.from(opts.icsContent, 'utf8'),
          contentType: `text/calendar; method=${method}`,
        },
      ]
    : undefined;
  return sendEmail(
    {
      ...(opts.from ? { from: opts.from } : {}),
      to: opts.to,
      subject,
      html,
      text: htmlToText(html),
      ...(attachments ? { attachments } : {}),
      idempotencyKey: opts.idempotencyKey,
    },
    opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : undefined,
  );
}
