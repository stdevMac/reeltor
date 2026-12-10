import type { AssistantAction } from '@/components/assistant/chat-shell';

export type ConciergeClickEvent =
  | 'concierge_demo_clicked'
  | 'concierge_trial_clicked'
  | 'concierge_lead_captured';

/**
 * Classify a concierge CTA click for analytics.
 *
 * Prefer `href` + `kind` (locale-stable). Label matching is a last-resort
 * fallback for LLM actions that omit href — must cover en / es-AR / pt-BR.
 */
export function conciergeClickEvents(action: AssistantAction): ConciergeClickEvent[] {
  const events: ConciergeClickEvent[] = [];
  const href = (action.href ?? '').toLowerCase();
  const label = action.label.toLowerCase();

  if (
    href.includes('/demo') ||
    /(?:^|[^a-z])demo(?:[^a-z]|$)/i.test(label) ||
    /\bdemostraci[oó]n\b/i.test(label)
  ) {
    events.push('concierge_demo_clicked');
  }

  if (
    /sign-?up|checkout|intent=golive|intent=trial|\/pricing/.test(href) ||
    /\b(trial|sign\s*up|start|prueba|probar|gratis|registr|empezar|comenzar|teste|cadastro|come[cç]ar|assinar)\b/i.test(
      label,
    )
  ) {
    events.push('concierge_trial_clicked');
  }

  if (
    action.kind === 'contact' ||
    action.kind === 'handoff' ||
    /\b(contact|lead|contacto|contato|hablar|falar)\b/i.test(label)
  ) {
    events.push('concierge_lead_captured');
  }

  return events;
}
