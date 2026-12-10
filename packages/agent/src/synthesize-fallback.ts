import type { AgentResponse } from './types';
import type { ToolCallRecord } from './types';
import { getWorkflow } from './playbooks';
import { localizeAgentResponse } from './response-localization';

/**
 * Deterministic last-resort answer when the LLM exhausts tool rounds without
 * producing a final answer. Grounded only in tool summaries/data already fetched.
 */
export function synthesizeFallback(
  toolCalls: ToolCallRecord[],
  toolResults: Array<{ name: string; summary: string }>,
  persona: 'ops',
  locale: string,
  userMessage: string,
): AgentResponse | null {
  const names = new Set(toolCalls.map((t) => t.name));
  const dataBlob = toolResults.map((t) => t.summary).join(' ');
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
          'Check your activation checklist on Home — finish profile, subscription, WhatsApp pairing, and your first listing.',
        steps: [
          'Open Home for the setup checklist.',
          'Complete subscription and connect WhatsApp.',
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
    if (names.has('explain_locked_feature') && /matching|pro/i.test(dataBlob + userMessage)) {
      return localized({
        answer:
          'Lead matching campaigns are a Pro feature. Upgrade from Billing or ask your owner to move the workspace to Pro.',
        steps: ['Open Billing to compare Solo and Pro.'],
        actions: [
          {
            label: 'Open Billing',
            href: `/${locale}/app/billing`,
            kind: 'navigate',
            disabled: false,
            disabled_reason: null,
          },
        ],
        follow_ups: ['Why can’t I access billing?', 'What does Pro include?'],
      });
    }
    if (names.has('explain_locked_feature') && /billing|owner/i.test(dataBlob)) {
      return localized({
        answer:
          'Billing is owner-only on your workspace. Ask your account owner to open Billing or upgrade the plan.',
        steps: ['Ask your owner to sign in and go to Billing in the sidebar.'],
        actions: [
          {
            label: 'Open Billing',
            href: `/${locale}/app/billing`,
            kind: 'navigate',
            disabled: true,
            disabled_reason: 'Owner access required',
          },
        ],
        follow_ups: ['How do I connect WhatsApp?', 'What should I set up first?'],
      });
    }

    const whatsappTools = [
      'get_workflow',
      'get_plugin_or_integration_status',
      'search_operator_help',
      'navigate_to_tab',
    ];
    if (whatsappTools.some((n) => names.has(n)) || /whatsapp/i.test(userMessage)) {
      const wf = getWorkflow('whatsapp');
      return localized({
        answer:
          'Connect your work WhatsApp from the WhatsApp page — click Connect and complete the Kapso pairing flow.',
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

    if (names.has('get_workflow') && /listing|import|publish|video/i.test(userMessage + dataBlob)) {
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
        follow_ups: ['How do I connect WhatsApp?', 'Where are video credits?'],
      });
    }

    if (names.has('get_workflow') && /inbox|pause|conversation/i.test(userMessage + dataBlob)) {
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

    if (
      names.has('search_operator_help') ||
      names.has('get_active_tab_help') ||
      /pricing|cost|plan/i.test(userMessage)
    ) {
      return localized({
        answer:
          'Plan details and upgrades live under Billing in your dashboard. Open Billing to see your current plan, credits, and invoices.',
        steps: ['Go to Billing from the sidebar to view Solo/Pro and your subscription.'],
        actions: [
          {
            label: 'Open Billing',
            href: `/${locale}/app/billing`,
            kind: 'navigate',
            disabled: false,
            disabled_reason: null,
          },
        ],
        follow_ups: ['Why can’t I access billing?', 'How do I connect WhatsApp?'],
      });
    }
  }

  return null;
}
