import { eq } from 'drizzle-orm';
import { assistantEscalations, db, users } from '@reeltor/db';
import type { AssistantSupportEmailPayload } from './outbox-publisher.js';
import { sendWorkerEmail } from './email-sender.js';

const DEFAULT_TIMEOUT_MS = 15_000;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function recipients(): string[] {
  return (
    process.env.ADMIN_EMAILS ??
    process.env.SALES_NOTIFICATION_EMAIL ??
    ''
  )
    .split(',')
    .map((email) => email.trim())
    .filter(Boolean);
}

export interface AssistantSupportEmailDeps {
  fetchImpl?: typeof fetch;
  loadUserEmail?: (userId: string) => Promise<string | null>;
  markNotified?: (escalationId: string) => Promise<void>;
  timeoutMs?: number;
}

async function defaultLoadUserEmail(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.email ?? null;
}

async function defaultMarkNotified(escalationId: string): Promise<void> {
  await db
    .update(assistantEscalations)
    .set({ status: 'notified', notifyError: null, updatedAt: new Date() })
    .where(eq(assistantEscalations.id, escalationId));
}

export async function deliverAssistantSupportEmail(
  payload: AssistantSupportEmailPayload,
  idempotencyKey: string,
  deps: AssistantSupportEmailDeps = {},
): Promise<void> {
  const to = recipients();
  if (to.length === 0) {
    throw new Error('support email transport is not configured');
  }

  const userEmail = await (deps.loadUserEmail ?? defaultLoadUserEmail)(
    payload.userId,
  );
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const productName = process.env.PRODUCT_NAME ?? 'Realtor';

  let res: Awaited<ReturnType<typeof sendWorkerEmail>>;
  try {
    res = await sendWorkerEmail(
      {
        to,
        subject: `[${productName}] Support escalation`,
        html: `<p>${escapeHtml(payload.issue)}</p>${
          userEmail ? `<p>User: ${escapeHtml(userEmail)}</p>` : ''
        }<p>Escalation ID: ${escapeHtml(payload.escalationId)}</p>`,
        idempotencyKey,
      },
      {
        fetchImpl: deps.fetchImpl,
        apiKey: process.env.RESEND_API_KEY,
        timeoutMs,
      },
    );
  } catch (err) {
    if (err instanceof Error && err.message.includes('timed out')) {
      throw new Error(`support email timed out after ${timeoutMs}ms`);
    }
    throw err;
  }

  if (!res.sent) {
    throw new Error(
      `support email rejected (${res.status ?? 'unconfigured'})${res.detail ? `: ${res.detail}` : ''}`,
    );
  }

  await (deps.markNotified ?? defaultMarkNotified)(payload.escalationId);
}
