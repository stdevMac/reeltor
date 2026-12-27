/**
 * Decoupled worker email delivery helper.
 *
 * Delegates to `@reeltor/storage-notify`'s unified `sendEmail` transport
 * (Wave 2B's `EmailTransport`: `log` | `smtp` | `resend`) whenever exported,
 * and falls back cleanly to structured stdout logging (`EMAIL_PROVIDER=log`)
 * or bounded HTTP delivery when an explicit API key / test `fetchImpl` is
 * supplied. Zero direct `resend` SDK dependency in `apps/worker`.
 */
import * as storageNotify from '@reeltor/storage-notify/notify';

export interface WorkerEmailAttachment {
  filename: string;
  content: string | Buffer;
  contentType: string;
}

export interface WorkerEmailMessage {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  idempotencyKey?: string;
  attachments?: WorkerEmailAttachment[];
}

export interface WorkerEmailDeps {
  fetchImpl?: typeof fetch;
  apiKey?: string;
  from?: string;
  timeoutMs?: number;
  provider?: string;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const RESEND_ENDPOINT = 'https://api.resend.com/emails';

function isAbortError(err: unknown): boolean {
  if (err == null || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  const code = (err as { code?: unknown }).code;
  return (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    code === 'UND_ERR_ABORTED'
  );
}

type StorageNotifySendEmail = (
  msg: {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  idempotencyKey?: string;
  attachments?: Array<{
    filename: string;
    content: string | Buffer;
    contentType?: string;
  }>;
  },
  opts?: { timeoutMs?: number },
) => Promise<{ sent: boolean; skipped?: string }>;

function resolveStorageNotifySendEmail(): StorageNotifySendEmail | null {
  const mod = storageNotify as Record<string, unknown>;
  return typeof mod.sendEmail === 'function'
    ? (mod.sendEmail as StorageNotifySendEmail)
    : null;
}

const EMAIL_SETTING_KEYS = [
  'EMAIL_PROVIDER',
  'EMAIL_FROM',
  'RESEND_API_KEY',
] as const;

async function readLiveEmailSettings(): Promise<
  Partial<Record<(typeof EMAIL_SETTING_KEYS)[number], string | undefined>>
> {
  try {
    const mod = await import('@reeltor/db');
    if (typeof mod.getSettings === 'function') {
      return await mod.getSettings(EMAIL_SETTING_KEYS);
    }
  } catch {
    // DB-free unit tests fall back to process.env.
  }
  return {};
}

export async function sendWorkerEmail(
  msg: WorkerEmailMessage,
  deps: WorkerEmailDeps = {},
): Promise<{ sent: boolean; status?: number; detail?: string }> {
  // When caller injects explicit test deps (`fetchImpl` or `apiKey`), skip DB
  // settings lookup so catalog defaults (`EMAIL_PROVIDER='log'`) never shadow
  // injected Resend test seams or stall on an unreachable test DB.
  const needsLive = !deps.fetchImpl && !deps.apiKey;
  const live = needsLive ? await readLiveEmailSettings() : {};
  const explicitFrom = msg.from ?? deps.from;
  const from =
    explicitFrom ??
    live.EMAIL_FROM ??
    process.env.EMAIL_FROM ??
    process.env.RESEND_FROM ??
    'Realtor <noreply@localhost>';

  // If caller did NOT inject a custom fetchImpl (test seam), prefer the shared
  // EmailTransport from @reeltor/storage-notify when available (Wave 2B).
  if (!deps.fetchImpl) {
    const sharedSend = resolveStorageNotifySendEmail();
    if (sharedSend) {
      // `from` is passed only when explicit: the transport resolves the live
      // EMAIL_FROM itself, and a placeholder here would override it.
      const result = await sharedSend(
        {
          to: msg.to,
          ...(explicitFrom ? { from: explicitFrom } : {}),
          subject: msg.subject,
          html: msg.html,
          text: msg.text,
          idempotencyKey: msg.idempotencyKey,
          attachments: msg.attachments,
        },
        { timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS },
      );
      return result.sent
        ? { sent: true }
        : { sent: false, detail: result.skipped ?? 'not_sent' };
    }
  }

  const resolvedApiKey =
    deps.apiKey ?? live.RESEND_API_KEY ?? process.env.RESEND_API_KEY;
  const provider = (
    deps.provider ??
    (deps.apiKey ? 'resend' : undefined) ??
    live.EMAIL_PROVIDER ??
    process.env.EMAIL_PROVIDER ??
    (resolvedApiKey ? 'resend' : 'log')
  ).toLowerCase();

  if (provider === 'log') {
    console.log(
      JSON.stringify({
        event: 'email.log',
        to: msg.to,
        from,
        subject: msg.subject,
        idempotencyKey: msg.idempotencyKey,
        hasAttachments: Boolean(msg.attachments?.length),
      }),
    );
    return { sent: true };
  }

  const apiKey = resolvedApiKey;
  if (!apiKey) {
    return { sent: false, detail: 'no_api_key' };
  }

  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const attachments = msg.attachments?.map((a) => ({
    filename: a.filename,
    content: Buffer.isBuffer(a.content)
      ? a.content.toString('base64')
      : a.content,
    content_type: a.contentType,
  }));

  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        ...(msg.idempotencyKey
          ? { 'idempotency-key': msg.idempotencyKey }
          : {}),
      },
      body: JSON.stringify({
        from,
        to: msg.to,
        subject: msg.subject,
        ...(msg.html ? { html: msg.html } : {}),
        ...(msg.text ? { text: msg.text } : {}),
        ...(attachments ? { attachments } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (isAbortError(err)) {
      throw new Error(`email delivery timed out after ${timeoutMs}ms`);
    }
    throw err;
  }

  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 500);
    return { sent: false, status: res.status, detail };
  }
  return { sent: true, status: res.status };
}
