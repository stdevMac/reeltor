export type AssistantAnalyticsEvent =
  | 'concierge_open'
  | 'concierge_message_sent'
  | 'concierge_action_clicked'
  | 'concierge_retry'
  | 'concierge_lead_captured'
  | 'concierge_demo_clicked'
  | 'concierge_trial_clicked'
  | 'ops_assistant_open'
  | 'ops_assistant_message_sent'
  | 'ops_assistant_action_clicked'
  | 'ops_assistant_retry'
  | 'ops_support_escalated';

export function trackAssistantEvent(
  event: AssistantAnalyticsEvent,
  metadata?: Record<string, unknown>,
): void {
  if (typeof window === 'undefined') return;
  void fetch('/api/assistant/track', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event, metadata }),
    keepalive: true,
  }).catch(() => {});
}
