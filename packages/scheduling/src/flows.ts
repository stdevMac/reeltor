import type { Slot } from './expand';

/**
 * WhatsApp Flows viewing booking.
 *
 * This module is PURE: it builds the outgoing interactive payload and parses the
 * `nfm_reply` that comes back. Sending is the wa-kapso client's job and the
 * session lookup is the runner's, so the whole booking contract stays testable
 * without WhatsApp.
 *
 * Slot ids are the slot's own UTC ISO instant. There is no server-side index to
 * keep in sync, a replayed id is just an instant, and the runner re-validates it
 * against computeOpenSlots before booking exactly like the numbered path does.
 */
export const MAX_FLOW_SLOTS = 20;

type FlowLocale = 'en' | 'es' | 'pt';

const COPY: Record<
  FlowLocale,
  { body: (label: string | null) => string; cta: string; screenTitle: string }
> = {
  en: {
    body: (label) =>
      label ? `Pick a time to visit ${label}.` : 'Pick a time to visit.',
    cta: 'Choose a time',
    screenTitle: 'Book a viewing',
  },
  es: {
    body: (label) =>
      label
        ? `Elegí un horario para visitar ${label}.`
        : 'Elegí un horario para visitar.',
    cta: 'Elegir horario',
    screenTitle: 'Reservar visita',
  },
  pt: {
    body: (label) =>
      label
        ? `Escolha um horário para visitar ${label}.`
        : 'Escolha um horário para visitar.',
    cta: 'Escolher horário',
    screenTitle: 'Agendar visita',
  },
};

const INTL_LOCALE: Record<FlowLocale, string> = {
  en: 'en',
  es: 'es-AR',
  pt: 'pt-BR',
};

export interface ViewingFlowPayload {
  type: 'interactive';
  interactive: {
    type: 'flow';
    body: { text: string };
    action: {
      name: 'flow';
      parameters: {
        flow_message_version: '3';
        flow_id: string;
        flow_token: string;
        flow_cta: string;
        flow_action: 'navigate';
        flow_action_payload: {
          screen: 'VIEWING_SLOTS';
          data: { title: string; slots: { id: string; title: string }[] };
        };
      };
    };
  };
}

export function buildViewingFlowPayload(args: {
  flowId: string;
  flowToken: string;
  locale: FlowLocale;
  listingLabel: string | null;
  timezone: string;
  slots: Slot[];
}): ViewingFlowPayload {
  const copy = COPY[args.locale];
  const fmt = new Intl.DateTimeFormat(INTL_LOCALE[args.locale], {
    timeZone: args.timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return {
    type: 'interactive',
    interactive: {
      type: 'flow',
      body: { text: copy.body(args.listingLabel) },
      action: {
        name: 'flow',
        parameters: {
          flow_message_version: '3',
          flow_id: args.flowId,
          flow_token: args.flowToken,
          flow_cta: copy.cta,
          flow_action: 'navigate',
          flow_action_payload: {
            screen: 'VIEWING_SLOTS',
            data: {
              title: copy.screenTitle,
              slots: args.slots.slice(0, MAX_FLOW_SLOTS).map((s) => ({
                id: s.startUtc.toISOString(),
                title: fmt.format(s.startUtc),
              })),
            },
          },
        },
      },
    },
  };
}

/**
 * Parse the buyer's Flow submission. Returns null on ANY doubt (bad JSON, token
 * mismatch, unparsable instant) so a malformed or replayed payload falls through
 * to the normal conversation instead of booking something.
 */
export function parseViewingFlowReply(args: {
  flowToken: string;
  responseJson: string;
}): { flowToken: string; startAtIso: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(args.responseJson);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const p = parsed as { flow_token?: unknown; slot_id?: unknown };
  if (typeof p.flow_token !== 'string' || p.flow_token !== args.flowToken)
    return null;
  if (typeof p.slot_id !== 'string') return null;
  const at = new Date(p.slot_id);
  if (Number.isNaN(at.getTime()) || at.toISOString() !== p.slot_id) return null;
  return { flowToken: args.flowToken, startAtIso: p.slot_id };
}
