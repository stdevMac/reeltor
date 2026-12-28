import type { AgentResponse } from './types';
import type { ToolCallRecord } from './types';
import { wantsOpsBillingNav, wantsOpsProductPricing } from './intent-routing';
import { getWorkflow } from './playbooks';
import { localizeAgentResponse } from './response-localization';

/**
 * Deterministic last-resort answer when the LLM exhausts tool rounds without
 * producing a final answer. Grounded only in tool summaries/data already fetched.
 */
export function synthesizeFallback(
  toolCalls: ToolCallRecord[],
  _toolResults: Array<{ name: string; summary: string }>,
  persona: 'ops',
  locale: string,
  userMessage: string,
): AgentResponse | null {
  const names = new Set(toolCalls.map((t) => t.name));
  const topic = requestedTopic(toolCalls);
  const localized = (response: AgentResponse) => localizeAgentResponse(response, locale);

  if (persona === 'ops') {
    if (names.has('delegate_to_strategy_or_analytics')) {
      return localized({
        answer:
          'Revenue and funnel questions are best handled in Reports — I can hand you off there without guessing numbers.',
        steps: ['Open Reports from the sidebar for portfolio performance numbers.'],
        actions: [
          {
            label: 'Open Reports',
            href: `/${locale}/app/reports`,
            kind: 'handoff',
            disabled: false,
            disabled_reason: null,
          },
        ],
        follow_ups: ['How do I connect WhatsApp?', 'Where is listing activity?'],
      });
    }
    if (names.has('create_support_escalation')) {
      return localized({
        answer:
          'I can escalate this to support — describe what you tried and any error messages, and our team will follow up by email.',
        steps: [
          'Share steps to reproduce and screenshots if possible.',
          'Support follows up from your account email.',
        ],
        actions: [
          {
            label: 'Open Settings',
            href: `/${locale}/app/settings`,
            kind: 'navigate',
            disabled: false,
            disabled_reason: null,
          },
        ],
        follow_ups: ['How do I connect WhatsApp?', 'What should I set up first?'],
      });
    }
    if (names.has('get_setup_status') || /setup|onboarding/i.test(userMessage)) {
      return localized({
        answer:
          'Check your activation checklist on Home: finish your profile, connect WhatsApp, and add your first listing.',
        steps: [
          'Open Home for the setup checklist.',
          'Connect WhatsApp.',
          'Import or create your first listing.',
        ],
        actions: [
          {
            label: 'Open Home',
            href: `/${locale}/app`,
            kind: 'navigate',
            disabled: false,
            disabled_reason: null,
          },
        ],
        follow_ups: ['How do I connect WhatsApp?', 'How do I import a listing?'],
      });
    }
    if (names.has('explain_locked_feature')) {
      return localized(noPaidPlans(locale));
    }

    if (
      topic === 'whatsapp' ||
      (!topic &&
        (names.has('get_plugin_or_integration_status') || /whatsapp/i.test(userMessage)))
    ) {
      const wf = getWorkflow('whatsapp');
      return localized({
        answer:
          'Connect your work WhatsApp from the WhatsApp page: click Connect and follow the pairing steps.',
        steps: wf?.steps ?? [
          'Open WhatsApp in the sidebar.',
          'Click Connect and follow the pairing steps.',
        ],
        actions: [
          {
            label: 'Open WhatsApp',
            href: `/${locale}/app/whatsapp`,
            kind: 'navigate',
            disabled: false,
            disabled_reason: null,
          },
        ],
        follow_ups: ['What should I set up first?', 'How do I add a listing?'],
      });
    }

    if (topic === 'listings') {
      const wf = getWorkflow('listings');
      return localized({
        answer:
          'Import or create listings from Listings → New, add photos, generate video, then publish when ready.',
        steps: wf?.steps ?? [
          'Go to Listings → New to import a URL.',
          'Upload photos and generate video.',
          'Publish from the Publishing tab.',
        ],
        actions: [
          {
            label: 'Open Listings',
            href: `/${locale}/app/listings`,
            kind: 'navigate',
            disabled: false,
            disabled_reason: null,
          },
        ],
        follow_ups: ['How do I connect WhatsApp?', 'What should I set up first?'],
      });
    }

    if (topic === 'inbox') {
      const wf = getWorkflow('inbox');
      return localized({
        answer:
          'Open Inbox to manage buyer threads — you can pause AI per conversation or approve viewing holds from there.',
        steps: wf?.steps ?? [
          'Open Inbox from the sidebar.',
          'Select a thread to pause AI or reply yourself.',
        ],
        actions: [
          {
            label: 'Open Inbox',
            href: `/${locale}/app/inbox`,
            kind: 'navigate',
            disabled: false,
            disabled_reason: null,
          },
        ],
        follow_ups: ['How do I connect WhatsApp?', 'How do I add a listing?'],
      });
    }

    const helpQueries = toolCalls
      .filter((t) => t.name === 'search_operator_help')
      .map((t) => String(t.arguments.query ?? ''))
      .join(' ');
    if (
      topic === 'billing' ||
      (!topic &&
        (wantsOpsProductPricing(userMessage) ||
          wantsOpsBillingNav(userMessage) ||
          /\b(pricing|billing|(paid|premium|my|your|subscription) plans?)\b/i.test(
            `${userMessage} ${helpQueries}`,
          )))
    ) {
      return localized(noPaidPlans(locale));
    }
  }

  return null;
}

/** The app area the turn looked up. Any other area has no canned answer here. */
function requestedTopic(toolCalls: ToolCallRecord[]): string | null {
  for (const call of [...toolCalls].reverse()) {
    if (call.name === 'get_workflow') return String(call.arguments.id ?? '') || null;
    if (call.name === 'navigate_to_tab') return String(call.arguments.tab_id ?? '') || null;
  }
  return null;
}

/** Self-hosted: there is no billing page, plan or credit balance to send anyone to. */
function noPaidPlans(locale: string): AgentResponse {
  return {
    answer:
      'There are no paid plans or billing here: every feature is included. Your administrator can set optional usage limits.',
    steps: ['Open Settings to review your workspace.'],
    actions: [
      {
        label: 'Open Settings',
        href: `/${locale}/app/settings`,
        kind: 'navigate',
        disabled: false,
        disabled_reason: null,
      },
    ],
    follow_ups: ['How do I connect WhatsApp?', 'What should I set up first?'],
  };
}
