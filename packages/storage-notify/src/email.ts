import nodemailer, { type Transporter } from 'nodemailer';
import { Resend } from 'resend';
import { createHash, randomUUID } from 'node:crypto';
import { env } from './env';

export interface EmailRuntimeSettings {
  EMAIL_PROVIDER?: string;
  EMAIL_FROM?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_SECURE?: string;
  RESEND_API_KEY?: string;
}

const EMAIL_SETTING_KEYS = [
  'EMAIL_PROVIDER',
  'EMAIL_FROM',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_SECURE',
  'RESEND_API_KEY',
] as const;

type LiveSettingsFetcher = (
  keys: readonly string[],
) => Promise<Record<string, string | undefined>>;

async function loadLiveEmailSettings(): Promise<EmailRuntimeSettings | null> {
  const fetcher = (
    globalThis as { __reeltorGetSettings__?: LiveSettingsFetcher }
  ).__reeltorGetSettings__;
  if (typeof fetcher !== 'function') return null;
  try {
    return (await fetcher(EMAIL_SETTING_KEYS)) as EmailRuntimeSettings;
  } catch {
    return null;
  }
}

export type EmailProvider = 'log' | 'smtp' | 'resend';

export interface EmailAttachment {
  filename: string;
  content: string | Buffer;
  contentType?: string;
  encoding?: 'base64' | 'utf8';
}

export interface EmailMessage {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  replyTo?: string | string[];
  headers?: Record<string, string>;
  attachments?: EmailAttachment[];
  idempotencyKey?: string;
}

export type EmailSkipReason = 'no_client' | 'no_recipient' | 'no_postal_address';

export interface EmailSendResult {
  sent: boolean;
  provider: EmailProvider;
  messageId?: string;
  skipped?: EmailSkipReason;
}

export interface EmailTransport {
  readonly provider: EmailProvider;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export class EmailSendError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'EmailSendError';
  }
}

function normalizeRecipients(to: string | string[]): string[] {
  const list = Array.isArray(to) ? to : [to];
  return list.map((r) => r.trim()).filter(Boolean);
}

/**
 * Resolve default From address: live DB/env EMAIL_FROM → RESEND_FROM → safe localhost default.
 */
export function defaultEmailFrom(overrides?: EmailRuntimeSettings | null): string {
  return (
    overrides?.EMAIL_FROM?.trim() ||
    process.env.EMAIL_FROM?.trim() ||
    env.EMAIL_FROM?.trim() ||
    process.env.RESEND_FROM?.trim() ||
    env.RESEND_FROM?.trim() ||
    'Realtor <noreply@localhost>'
  );
}

/**
 * Resolve active email provider.
 *
 * - Explicit `EMAIL_PROVIDER=log|smtp|resend` always wins.
 * - When unset (or default `log` with explicit credentials in overrides/env):
 *   uses `smtp` if `SMTP_HOST` is set, `resend` if `RESEND_API_KEY`
 *   is set, and `log` otherwise (zero-account default!).
 */
export function resolveEmailProvider(
  overrides?: EmailRuntimeSettings | null,
): EmailProvider {
  const explicit = (
    overrides?.EMAIL_PROVIDER ??
    process.env.EMAIL_PROVIDER ??
    env.EMAIL_PROVIDER
  )
    ?.trim()
    .toLowerCase();
  if (explicit === 'smtp' || explicit === 'resend') {
    return explicit;
  }
  const hasExplicitEnvLog =
    (process.env.EMAIL_PROVIDER ?? env.EMAIL_PROVIDER)?.trim().toLowerCase() ===
    'log';
  // Note: settings-store catalog defaults EMAIL_PROVIDER to 'log'. If overrides
  // came from the catalog default while SMTP_HOST or RESEND_API_KEY was set,
  // only honor 'log' when no explicit provider override was requested AND
  // neither SMTP nor Resend is configured, OR when EMAIL_PROVIDER=log was explicitly set in env.
  if (explicit === 'log' && (hasExplicitEnvLog || !overrides)) {
    return 'log';
  }
  if ((overrides?.SMTP_HOST ?? process.env.SMTP_HOST ?? env.SMTP_HOST)?.trim()) {
    return 'smtp';
  }
  if (
    (overrides?.RESEND_API_KEY ?? process.env.RESEND_API_KEY ?? env.RESEND_API_KEY)?.trim()
  ) {
    return 'resend';
  }
  return 'log';
}

/**
 * Links an operator must be able to read off the log transport, or nobody can
 * finish signing in, resetting a password or joining a team without SMTP.
 */
const ACTION_LINK_PATTERNS = [
  /https?:\/\/[^\s"'<>]+\/api\/auth\/callback\/[^\s"'<>]+/i,
  /https?:\/\/[^\s"'<>]+\/reset-password\?token=[^\s"'<>]+/i,
  /https?:\/\/[^\s"'<>]+\/app\/team\/join\?token=[^\s"'<>]+/i,
];

function extractMagicLinkUrl(message: EmailMessage): string | undefined {
  const haystack = `${message.text ?? ''}\n${message.html ?? ''}`;
  for (const pattern of ACTION_LINK_PATTERNS) {
    const match = pattern.exec(haystack);
    // htmlToText renders links as "label (url)"; drop the closing punctuation.
    if (match) return match[0].replace(/&amp;/g, '&').replace(/[).,;]+$/, '');
  }
  return undefined;
}

// ──────────────────────────────────────────────────────────────────────────
// Log transport (zero-account default)
// ──────────────────────────────────────────────────────────────────────────

export function createLogEmailTransport(
  logger: (line: string) => void = (line) => {
    // eslint-disable-next-line no-console
    console.info(line);
  },
  overrides?: EmailRuntimeSettings | null,
): EmailTransport {
  return {
    provider: 'log',
    async send(message: EmailMessage): Promise<EmailSendResult> {
      const recipients = normalizeRecipients(message.to);
      if (recipients.length === 0) {
        return { sent: false, provider: 'log', skipped: 'no_recipient' };
      }
      const messageId = `log-${randomUUID()}`;
      const magicLinkUrl = extractMagicLinkUrl(message);
      const record = {
        event: 'email.log',
        messageId,
        from: message.from ?? defaultEmailFrom(overrides),
        to: recipients,
        subject: message.subject,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((a) => ({
                filename: a.filename,
                contentType: a.contentType ?? 'application/octet-stream',
              })),
            }
          : {}),
        ...(magicLinkUrl ? { magicLinkUrl } : {}),
      };
      logger(JSON.stringify(record));
      return { sent: true, provider: 'log', messageId };
    },
  };
}

// ──────────────────────────────────────────────────────────────────────────
// SMTP transport (nodemailer, MIT)
// ──────────────────────────────────────────────────────────────────────────

let cachedSmtpTransport: Transporter | null = null;
let cachedSmtpKey: string | null = null;

function getSmtpTransporter(
  overrides?: EmailRuntimeSettings | null,
): Transporter | null {
  const host = (overrides?.SMTP_HOST ?? process.env.SMTP_HOST ?? env.SMTP_HOST)?.trim();
  if (!host) return null;

  const rawPort = (overrides?.SMTP_PORT ?? process.env.SMTP_PORT ?? env.SMTP_PORT)?.trim();
  const rawSecure = (overrides?.SMTP_SECURE ?? process.env.SMTP_SECURE ?? env.SMTP_SECURE)
    ?.trim()
    .toLowerCase();
  const port = rawPort ? Number(rawPort) : rawSecure === 'true' ? 465 : 587;
  // Port 465 is implicit TLS by definition. SMTP_SECURE defaults to 'false' in
  // the settings catalog and in compose, and a plaintext socket to 465 hangs
  // until the greeting timeout, so the port wins over that default.
  const secure = port === 465 || rawSecure === 'true' || rawSecure === '1';
  const user = (overrides?.SMTP_USER ?? process.env.SMTP_USER ?? env.SMTP_USER)?.trim();
  const pass = overrides?.SMTP_PASS ?? process.env.SMTP_PASS ?? env.SMTP_PASS;

  const passHash = pass
    ? createHash('sha256').update(pass).digest('hex').slice(0, 16)
    : '';
  const cacheKey = `${host}|${port}|${secure}|${user ?? ''}|${passHash}`;
  if (cachedSmtpTransport && cachedSmtpKey === cacheKey) {
    return cachedSmtpTransport;
  }

  cachedSmtpTransport = nodemailer.createTransport({
    host,
    port: Number.isFinite(port) && port > 0 ? port : 587,
    secure,
    ...(user ? { auth: { user, pass: pass ?? '' } } : {}),
  });
  cachedSmtpKey = cacheKey;
  return cachedSmtpTransport;
}

export function createSmtpEmailTransport(
  overrides?: EmailRuntimeSettings | null,
): EmailTransport {
  return {
    provider: 'smtp',
    async send(message: EmailMessage): Promise<EmailSendResult> {
      const recipients = normalizeRecipients(message.to);
      if (recipients.length === 0) {
        return { sent: false, provider: 'smtp', skipped: 'no_recipient' };
      }
      const transporter = getSmtpTransporter(overrides);
      if (!transporter) {
        return { sent: false, provider: 'smtp', skipped: 'no_client' };
      }
      const info = await transporter.sendMail({
        from: message.from ?? defaultEmailFrom(overrides),
        to: recipients,
        subject: message.subject,
        ...(message.html !== undefined ? { html: message.html } : {}),
        ...(message.text !== undefined ? { text: message.text } : {}),
        ...(message.replyTo !== undefined ? { replyTo: message.replyTo } : {}),
        ...(message.headers ? { headers: message.headers } : {}),
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((att) => ({
                filename: att.filename,
                content:
                  typeof att.content === 'string' && att.encoding === 'base64'
                    ? Buffer.from(att.content, 'base64')
                    : att.content,
                ...(att.contentType ? { contentType: att.contentType } : {}),
              })),
            }
          : {}),
      });
      return {
        sent: true,
        provider: 'smtp',
        messageId: typeof info?.messageId === 'string' ? info.messageId : undefined,
      };
    },
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Resend transport
// ──────────────────────────────────────────────────────────────────────────

let cachedResend: Resend | null = null;
let cachedResendKey: string | null = null;

function getResendClient(
  overrides?: EmailRuntimeSettings | null,
): Resend | null {
  const apiKey = (
    overrides?.RESEND_API_KEY ??
    process.env.RESEND_API_KEY ??
    env.RESEND_API_KEY
  )?.trim();
  if (!apiKey) return null;
  if (cachedResend && cachedResendKey === apiKey) return cachedResend;
  cachedResend = new Resend(apiKey);
  cachedResendKey = apiKey;
  return cachedResend;
}

export function createResendEmailTransport(
  overrides?: EmailRuntimeSettings | null,
): EmailTransport {
  return {
    provider: 'resend',
    async send(message: EmailMessage): Promise<EmailSendResult> {
      const recipients = normalizeRecipients(message.to);
      if (recipients.length === 0) {
        return { sent: false, provider: 'resend', skipped: 'no_recipient' };
      }
      const client = getResendClient(overrides);
      if (!client) {
        return { sent: false, provider: 'resend', skipped: 'no_client' };
      }
      const toValue =
        Array.isArray(message.to) ? recipients : (recipients[0] ?? '');
      const payload: Record<string, unknown> = {
        from: message.from ?? defaultEmailFrom(overrides),
        to: toValue,
        subject: message.subject,
        ...(message.html !== undefined ? { html: message.html } : {}),
        ...(message.text !== undefined ? { text: message.text } : {}),
        ...(message.replyTo !== undefined ? { replyTo: message.replyTo } : {}),
        ...(message.headers ? { headers: message.headers } : {}),
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((att) => ({
                filename: att.filename,
                content:
                  typeof att.content === 'string' && att.encoding === 'base64'
                    ? Buffer.from(att.content, 'base64')
                    : att.content,
                ...(att.contentType ? { contentType: att.contentType } : {}),
              })),
            }
          : {}),
      };
      const sendPayload = payload as unknown as Parameters<
        Resend['emails']['send']
      >[0];
      const sendOptions = message.idempotencyKey
        ? { idempotencyKey: message.idempotencyKey }
        : undefined;
      const result = sendOptions
        ? await client.emails.send(sendPayload, sendOptions)
        : await client.emails.send(sendPayload);
      if (result.error) {
        throw new EmailSendError(
          result.error.name ?? 'resend_error',
          `Resend send failed: ${result.error.name ?? 'unknown'} — ${result.error.message ?? ''}`.trim(),
        );
      }
      return {
        sent: true,
        provider: 'resend',
        messageId: result.data?.id,
      };
    },
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Unified transport factory & sendEmail()
// ──────────────────────────────────────────────────────────────────────────

let customTransportForTests: EmailTransport | null = null;

export function __emailResetForTests(): void {
  cachedSmtpTransport = null;
  cachedSmtpKey = null;
  cachedResend = null;
  cachedResendKey = null;
  customTransportForTests = null;
}

export function __setEmailTransportForTests(
  transport: EmailTransport | null,
): void {
  customTransportForTests = transport;
}

export function getEmailTransport(
  overrides?: EmailRuntimeSettings | null,
): EmailTransport {
  if (customTransportForTests) return customTransportForTests;
  const provider = resolveEmailProvider(overrides);
  if (provider === 'smtp') return createSmtpEmailTransport(overrides);
  if (provider === 'resend') return createResendEmailTransport(overrides);
  return createLogEmailTransport(undefined, overrides);
}

export async function getEmailTransportAsync(): Promise<EmailTransport> {
  if (customTransportForTests) return customTransportForTests;
  const live = await loadLiveEmailSettings();
  return getEmailTransport(live);
}

export interface SendEmailOptions {
  timeoutMs?: number;
}

/**
 * Send an email via the configured `EmailTransport` (`log` | `smtp` | `resend`).
 * Dynamically resolves live `instance_settings` (DB → env → default) on every send.
 * Supports HTML, plain text, replyTo, custom headers, idempotencyKey, and
 * attachments (including `text/calendar` `.ics` files).
 */
export async function sendEmail(
  message: EmailMessage,
  opts?: SendEmailOptions,
): Promise<EmailSendResult> {
  const transport = await getEmailTransportAsync();
  if (!opts?.timeoutMs) {
    return transport.send(message);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      transport.send(message),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new EmailSendError(
                'timeout',
                `Email send timed out after ${opts.timeoutMs}ms`,
              ),
            ),
          opts.timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
