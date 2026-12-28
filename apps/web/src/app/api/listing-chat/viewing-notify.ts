/**
 * Owner-notify payloads for listing-chat viewing turns. Public /book and
 * WhatsApp holds already write a viewing-notification outbox row; web chat
 * must use the same class of intent so a hold is not silent.
 */

const UNNAMED_BUYER = {
  en: 'A buyer',
  'es-AR': 'Un comprador',
  'pt-BR': 'Um comprador',
} as const;

export function listingChatHoldNotifyIntent(input: {
  viewingId: string;
  userId: string;
  buyerName: string | null;
  startAtIso: string;
  endAtIso?: string;
  listingLabel: string | null;
  agentPersonalJid: string | null;
  inboxUrl: string;
  agentTimezone: string | null;
  locale: string | null;
  agentEmail?: string | null;
  agentDisplayName?: string | null;
  agentLocale?: 'en' | 'es-AR' | 'pt-BR';
  whenText?: string;
}): {
  topic: 'viewing-notification';
  dedupeKey: string;
  payload: { notification: Record<string, unknown> } & Record<string, unknown>;
} {
  // Read by the agent, so the fallback is in the agent's language.
  const buyerName =
    input.buyerName?.trim() || UNNAMED_BUYER[input.agentLocale ?? 'en'];
  const notification = {
    kind: 'agent_new_request',
    userId: input.userId,
    viewingId: input.viewingId,
    buyerName,
    startAtIso: input.startAtIso,
    listingLabel: input.listingLabel,
    agentPersonalJid: input.agentPersonalJid,
    inboxUrl: input.inboxUrl,
    agentTimezone: input.agentTimezone,
    locale: input.locale,
  };
  const email = input.agentEmail
    ? {
        to: input.agentEmail,
        agentDisplayName: input.agentDisplayName ?? 'there',
        agentLocale: input.agentLocale ?? 'en',
        buyerName,
        whenText: input.whenText ?? input.startAtIso,
        listingLabel: input.listingLabel,
        inboxHref: input.inboxUrl,
        calendar: input.endAtIso
          ? {
              viewingId: input.viewingId,
              startAtIso: input.startAtIso,
              endAtIso: input.endAtIso,
            }
          : undefined,
      }
    : undefined;
  return {
    topic: 'viewing-notification',
    dedupeKey: `viewing-request_${input.viewingId}`,
    payload: {
      notification,
      ...(email
        ? {
            email,
            emailDelivery: {
              state: 'pending',
              idempotencyKey: `viewing-request_${input.viewingId}`,
            },
          }
        : {}),
    },
  };
}

export function listingChatNoSlotsEscalation(input: {
  to: string;
  agentDisplayName: string;
  agentLocale: 'en' | 'es-AR' | 'pt-BR';
  buyerName: string | null;
  inboxHref: string;
  listingLabel: string | null;
}): {
  to: string;
  agentDisplayName: string;
  agentLocale: 'en' | 'es-AR' | 'pt-BR';
  buyerName: string;
  said: null;
  note: string;
  inboxHref: string;
} {
  const label = input.listingLabel?.trim() || fallbackListingLabel(input.agentLocale);
  const buyer = input.buyerName?.trim() || fallbackBuyerName(input.agentLocale);
  return {
    to: input.to,
    agentDisplayName: input.agentDisplayName,
    agentLocale: input.agentLocale,
    buyerName: buyer,
    said: null,
    note: noSlotsSummary(input.agentLocale, label),
    inboxHref: input.inboxHref,
  };
}

function fallbackBuyerName(locale: 'en' | 'es-AR' | 'pt-BR'): string {
  if (locale === 'es-AR') return 'Un comprador';
  if (locale === 'pt-BR') return 'Um comprador';
  return 'A buyer';
}

function fallbackListingLabel(locale: 'en' | 'es-AR' | 'pt-BR'): string {
  if (locale === 'es-AR') return 'una propiedad';
  if (locale === 'pt-BR') return 'um imóvel';
  return 'a listing';
}

function noSlotsSummary(
  locale: 'en' | 'es-AR' | 'pt-BR',
  label: string,
): string {
  if (locale === 'es-AR') {
    return `Un comprador pidió visitar ${label}, pero no hay horarios de visita abiertos.`;
  }
  if (locale === 'pt-BR') {
    return `Um comprador pediu para visitar ${label}, mas não há horários de visita abertos.`;
  }
  return `A buyer asked to visit ${label}, but there are no open viewing slots.`;
}
