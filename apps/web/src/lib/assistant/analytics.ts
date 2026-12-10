import type { AssistantAnalyticsEvent } from '@/lib/assistant/analytics-client';

export type { AssistantAnalyticsEvent } from '@/lib/assistant/analytics-client';

export async function recordAssistantServerEvent(
  _userId: string | null,
  _event: AssistantAnalyticsEvent,
  _metadata?: Record<string, unknown>,
): Promise<void> {
  // No-op in OSS self-hosted builds (funnel analytics removed).
}
