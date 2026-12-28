/**
 * Worker email delivery through the shared `sendEmail` transport
 * (`log` | `smtp` | `resend`, resolved from the live instance settings).
 *
 * An injected `fetchImpl` posts to the Resend API directly instead; tests use
 * it to observe the request and its timeout.
 */
import { sendEmail } from '@reeltor/storage-notify/email';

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

export async function sendWorkerEmail(
  msg: WorkerEmailMessage,
  deps: WorkerEmailDeps = {},
): Promise<{ sent: boolean; status?: number; detail?: string }> {
  const explicitFrom = msg.from ?? deps.from;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (!deps.fetchImpl) {
    // `from` is passed only when explicit: the transport resolves the live
    // EMAIL_FROM itself, and a placeholder here would override it.
    const result = await sendEmail(
      {
        to: msg.to,
        ...(explicitFrom ? { from: explicitFrom } : {}),
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        idempotencyKey: msg.idempotencyKey,
        attachments: msg.attachments,
      },
      { timeoutMs },
    );
    return result.sent
      ? { sent: true }
      : { sent: false, detail: result.skipped ?? 'not_sent' };
  }

  const from =
    explicitFrom ??
    process.env.EMAIL_FROM ??
    process.env.RESEND_FROM ??
    'Realtor <noreply@localhost>';
  const apiKey = deps.apiKey ?? process.env.RESEND_API_KEY;
  if (!apiKey) {
    return { sent: false, detail: 'no_api_key' };
  }

  const attachments = msg.attachments?.map((a) => ({
    filename: a.filename,
    content: Buffer.isBuffer(a.content)
      ? a.content.toString('base64')
      : a.content,
    content_type: a.contentType,
  }));

  let res: Response;
  try {
    res = await deps.fetchImpl(RESEND_ENDPOINT, {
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
