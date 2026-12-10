import { eq } from 'drizzle-orm';
import { db, users } from '@reeltor/db';
import { sendEmail } from '@reeltor/storage-notify/email';
import { env } from '@/env';
import { escapeHtml } from '@/lib/escape-html';

const NOTIFY_TIMEOUT_MS = 8_000;

function salesRecipients(): string[] {
  const raw = env.ADMIN_EMAILS ?? process.env.SALES_NOTIFICATION_EMAIL;
  if (!raw) return [];
  return raw.split(',').map((e) => e.trim()).filter(Boolean);
}

async function deliverEmail(payload: {
  to: string[];
  subject: string;
  html: string;
}): Promise<{ sent: boolean; error?: string }> {
  if (payload.to.length === 0) {
    return { sent: false, error: 'no_recipient' };
  }
  try {
    const result = await sendEmail(
      {
        to: payload.to,
        subject: payload.subject,
        html: payload.html,
      },
      { timeoutMs: NOTIFY_TIMEOUT_MS },
    );
    if (!result.sent) {
      return { sent: false, error: result.skipped ?? 'email_not_sent' };
    }
    return { sent: true };
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : 'notify_failed',
    };
  }
}

export async function notifyMarketingLead(input: {
  leadId: string;
  name: string;
  email: string;
  intent: string;
}): Promise<{ sent: boolean; error?: string }> {
  const to = salesRecipients();
  return deliverEmail({
    to,
    subject: `[Realtor] New marketing lead (${input.intent})`,
    html: `<p><strong>${escapeHtml(input.name)}</strong> &lt;${escapeHtml(input.email)}&gt;</p>
<p>Intent: ${escapeHtml(input.intent)}</p>
<p>Lead ID: ${escapeHtml(input.leadId)}</p>`,
  });
}

export async function notifyAssistantEscalation(input: {
  escalationId: string;
  kind: 'sales' | 'support';
  issue: string;
  contactName?: string;
  contactEmail?: string;
  userId?: string;
}): Promise<{ sent: boolean; error?: string }> {
  const to = salesRecipients();
  let userEmail: string | undefined;
  if (input.userId) {
    const [row] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, input.userId))
      .limit(1);
    userEmail = row?.email ?? undefined;
  }
  return deliverEmail({
    to,
    subject: `[Realtor] ${input.kind === 'sales' ? 'Sales' : 'Support'} escalation`,
    html: `<p>${escapeHtml(input.issue)}</p>
${input.contactName ? `<p>From: ${escapeHtml(input.contactName)}</p>` : ''}
${input.contactEmail ? `<p>Email: ${escapeHtml(input.contactEmail)}</p>` : ''}
${userEmail ? `<p>User: ${escapeHtml(userEmail)}</p>` : ''}
<p>Escalation ID: ${escapeHtml(input.escalationId)}</p>`,
  });
}
