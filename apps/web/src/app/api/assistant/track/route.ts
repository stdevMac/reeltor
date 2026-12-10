import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/auth';
import { recordAssistantServerEvent, type AssistantAnalyticsEvent } from '@/lib/assistant/analytics';
import { clientIpFromHeaders, checkRateLimit } from '@/lib/rate-limit';

const EVENTS = new Set<AssistantAnalyticsEvent>([
  'concierge_open',
  'concierge_message_sent',
  'concierge_action_clicked',
  'concierge_retry',
  'concierge_lead_captured',
  'concierge_demo_clicked',
  'concierge_trial_clicked',
  'ops_assistant_open',
  'ops_assistant_message_sent',
  'ops_assistant_action_clicked',
  'ops_assistant_retry',
  'ops_support_escalated',
]);

export async function POST(req: NextRequest) {
  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimit(`assistant-track:${ip}`, 30, 60);
  if (!rl.allowed) {
    return NextResponse.json({ ok: true });
  }

  const parsed = z
    .object({
      event: z.string(),
      metadata: z.record(z.unknown()).optional(),
    })
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success || !EVENTS.has(parsed.data.event as AssistantAnalyticsEvent)) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }

  const session = await auth();
  await recordAssistantServerEvent(
    session?.user?.id ?? null,
    parsed.data.event as AssistantAnalyticsEvent,
    parsed.data.metadata,
  );

  return NextResponse.json({ ok: true });
}
