import type { ViewingCancelReason, ViewingNotification } from '@reeltor/scheduling';
import { buildOutcomePrompt } from '@reeltor/scheduling';


export interface ViewingSenders {
  /** Send a plain text to an arbitrary JID (the agent's personal number). */
  sendToJid: (jid: string, text: string) => Promise<void>;
  /** Production durable agent-facing provider boundary. */
  sendAgent?: (args: {
    deliveryKey: string;
    viewingId: string;
    jid: string;
    text: string;
  }) => Promise<void>;
  /** Send a buyer-facing message into the buyer's conversation thread. */
  sendBuyer: (args: {
    deliveryKey: string;
    conversationId: string | null;
    buyerJid: string | null;
    text: string;
    listingId: string | null;
  }) => Promise<void>;
  /**
   * FIX 1b (CAN-SPAM): true when the buyer's conversation is terminally
   * opted_out. Consulted BEFORE any buyer-facing viewing send (confirmations /
   * declines / expiries / reminders) so a buyer who said STOP is not messaged
   * again. Agent-facing notifications (`sendToJid`) never consult it. Optional
   * so pure tests / legacy callers that omit it keep the prior (always-send)
   * behaviour; production wires the DB-backed predicate.
   */
  isBuyerOptedOut?: (args: { conversationId: string | null; buyerJid: string | null }) => Promise<boolean>;
}

/**
 * FIX 1b: guard a buyer-facing viewing send behind the opt-out predicate. When
 * the buyer has opted out, the message is dropped (no send). When no predicate
 * is wired, sends proceed as before.
 */
async function sendBuyerUnlessOptedOut(
  senders: ViewingSenders,
  args: {
    deliveryKey: string;
    conversationId: string | null;
    buyerJid: string | null;
    text: string;
    listingId: string | null;
  },
): Promise<void> {
  if (senders.isBuyerOptedOut) {
    const optedOut = await senders.isBuyerOptedOut({
      conversationId: args.conversationId,
      buyerJid: args.buyerJid,
    });
    if (optedOut) return;
  }
  await senders.sendBuyer(args);
}

// ── i18n ──────────────────────────────────────────────────────────────────
// Buyer-facing viewing messages render in the buyer's chat locale; the agent
// "new request" ping renders in the agent's locale. es-AR is the default
// Spanish market and is VOSEO (te esperamos / elegí / respondé), never tuteo.
// We inline a per-locale copy map (mirroring packages/pipeline/src/notify.ts)
// because wa-runner doesn't bootstrap next-intl. Dates are formatted with
// Intl.DateTimeFormat keyed off the SAME locale as the copy, so a Spanish
// buyer sees a Spanish weekday/month.

type ViewingLocale = 'en' | 'es-AR' | 'pt-BR';

function normalizeLocale(locale: string | null | undefined): ViewingLocale {
  if (!locale) return 'en';
  if (locale === 'es-AR' || locale === 'es' || locale.startsWith('es-')) {
    return 'es-AR';
  }
  if (locale === 'pt-BR' || locale === 'pt' || locale.startsWith('pt-')) {
    return 'pt-BR';
  }
  if (locale === 'en' || locale.startsWith('en-')) return 'en';
  return 'en';
}

function whenText(iso: string, tz: string | null, locale: ViewingLocale): string {
  return new Intl.DateTimeFormat(locale, { timeZone: tz ?? 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

// Agent-facing "new viewing request" ping (sent to the agent's personal JID).
const AGENT_NEW_REQUEST_COPY: Record<
  ViewingLocale,
  (args: { when: string; label: string; buyerName: string | null; inboxUrl: string }) => string
> = {
  en: ({ when, label, buyerName, inboxUrl }) =>
    `New viewing request: ${when} for ${label}${buyerName ? ` (from ${buyerName})` : ''}. Approve: ${inboxUrl}`,
  'es-AR': ({ when, label, buyerName, inboxUrl }) =>
    `Nueva solicitud de visita: ${when} para ${label}${buyerName ? ` (de ${buyerName})` : ''}. Aprobá: ${inboxUrl}`,
  'pt-BR': ({ when, label, buyerName, inboxUrl }) =>
    `Nova solicitação de visita: ${when} para ${label}${buyerName ? ` (de ${buyerName})` : ''}. Aprove: ${inboxUrl}`,
};

// Buyer-facing decision messages (confirmed / declined / expired).
// `when` is pre-localized. `label` is the listing label. es-AR voseo.
// Cancellations branch on cancelReason via BUYER_CANCELLED_COPY below.
const BUYER_DECISION_COPY: Record<
  ViewingLocale,
  Record<'confirmed' | 'declined' | 'expired', (args: { when: string; label: string }) => string>
> = {
  en: {
    confirmed: ({ when, label }) => `Confirmed! See you ${when} at ${label}.`,
    declined: ({ label }) =>
      `Sorry, that time didn't work out. Reply here and we'll find another slot for ${label}.`,
    expired: ({ when }) => `Your hold for ${when} expired. Reply here to pick another time.`,
  },
  'es-AR': {
    confirmed: ({ when, label }) => `¡Confirmado! Te esperamos el ${when} en ${label}.`,
    declined: ({ label }) =>
      `Perdón, ese horario no funcionó. Respondé acá y buscamos otro horario para ${label}.`,
    expired: ({ when }) => `Tu reserva para el ${when} venció. Respondé acá para elegir otro horario.`,
  },
  'pt-BR': {
    confirmed: ({ when, label }) => `Confirmado! Te esperamos ${when} em ${label}.`,
    declined: ({ label }) =>
      `Desculpe, esse horário não deu certo. Responda aqui que a gente encontra outro horário para ${label}.`,
    expired: ({ when }) => `Sua reserva para ${when} expirou. Responda aqui para escolher outro horário.`,
  },
};

// Cancellations branch on WHY. 'listing_unavailable' keeps the historical
// wording (it is the only truthful one when the listing was deleted); the
// other two stop telling a buyer the property is gone when it is not.
const BUYER_CANCELLED_COPY: Record<
  ViewingLocale,
  Record<ViewingCancelReason, (args: { when: string; label: string }) => string>
> = {
  en: {
    agent: ({ when, label }) =>
      `Your viewing on ${when} at ${label} was cancelled. Reply here and we'll set up another time.`,
    buyer: ({ when }) => `We cancelled your viewing on ${when}. Reply here whenever you want another time.`,
    listing_unavailable: () =>
      'This viewing was cancelled because the listing is no longer available. Sorry for the inconvenience.',
  },
  'es-AR': {
    agent: ({ when, label }) =>
      `Se canceló tu visita del ${when} en ${label}. Respondé acá y coordinamos otro horario.`,
    buyer: ({ when }) => `Cancelamos tu visita del ${when}. Respondé acá cuando quieras otro horario.`,
    listing_unavailable: () =>
      'Esta visita se canceló porque la propiedad ya no está disponible. Disculpá las molestias.',
  },
  'pt-BR': {
    agent: ({ when, label }) =>
      `Sua visita de ${when} em ${label} foi cancelada. Responda aqui que a gente marca outro horário.`,
    buyer: ({ when }) => `Cancelamos sua visita de ${when}. Responda aqui quando quiser outro horário.`,
    listing_unavailable: () =>
      'Esta visita foi cancelada porque o imóvel não está mais disponível. Desculpe pelo transtorno.',
  },
};

const AGENT_REMINDER_COPY: Record<
  ViewingLocale,
  (args: { when: string; label: string; buyerName: string | null }) => string
> = {
  en: ({ when, label, buyerName }) =>
    `Heads up: viewing ${when} at ${label}${buyerName ? ` with ${buyerName}` : ''}.`,
  'es-AR': ({ when, label, buyerName }) =>
    `Aviso: visita el ${when} en ${label}${buyerName ? ` con ${buyerName}` : ''}.`,
  'pt-BR': ({ when, label, buyerName }) =>
    `Aviso: visita ${when} em ${label}${buyerName ? ` com ${buyerName}` : ''}.`,
};

// Buyer-facing reminder. es-AR voseo.
const BUYER_REMINDER_COPY: Record<ViewingLocale, (args: { when: string; label: string }) => string> = {
  en: ({ when, label }) => `Reminder: ${when} viewing at ${label}. See you there!`,
  'es-AR': ({ when, label }) => `Recordatorio: visita el ${when} en ${label}. ¡Te esperamos!`,
  'pt-BR': ({ when, label }) => `Lembrete: visita ${when} em ${label}. Te esperamos!`,
};

// Localized fallbacks for a missing listing label, per message family.
const LISTING_LABEL_FALLBACK: Record<ViewingLocale, { listing: string; property: string; viewing: string }> = {
  en: { listing: 'a listing', property: 'the property', viewing: 'your viewing' },
  'es-AR': { listing: 'una propiedad', property: 'la propiedad', viewing: 'tu visita' },
  'pt-BR': { listing: 'um imóvel', property: 'o imóvel', viewing: 'sua visita' },
};

// Optional manage link appended to a CONFIRMED message only. Absent on legacy
// payloads, so the sentence still reads correctly without it.
const MANAGE_LINK_COPY: Record<ViewingLocale, (url: string) => string> = {
  en: (url) => ` Need to change it? ${url}`,
  'es-AR': (url) => ` ¿Necesitás cambiarla? ${url}`,
  'pt-BR': (url) => ` Precisa mudar? ${url}`,
};

export async function handleViewingNotification(n: ViewingNotification, senders: ViewingSenders): Promise<void> {
  const agentLocale = normalizeLocale(n.locale);
  if (n.kind === 'agent_new_request') {
    if (!n.agentPersonalJid) return; // no personal number → email/inbox cover it
    const label = n.listingLabel ?? LISTING_LABEL_FALLBACK[agentLocale].listing;
    const text = AGENT_NEW_REQUEST_COPY[agentLocale]({
        when: whenText(n.startAtIso, n.agentTimezone, agentLocale),
        label,
        buyerName: n.buyerName,
        inboxUrl: n.inboxUrl,
      });
    if (senders.sendAgent && n.deliveryKey) {
      await senders.sendAgent({
        deliveryKey: n.deliveryKey,
        viewingId: n.viewingId,
        jid: n.agentPersonalJid,
        text,
      });
    } else {
      await senders.sendToJid(n.agentPersonalJid, text);
    }
    return;
  }
  if (n.kind === 'agent_reminder') {
    if (!n.agentPersonalJid) return; // nothing to reach; the agenda covers it
    const text = AGENT_REMINDER_COPY[agentLocale]({
      when: whenText(n.startAtIso, n.agentTimezone, agentLocale),
      label: n.listingLabel ?? LISTING_LABEL_FALLBACK[agentLocale].listing,
      buyerName: n.buyerName,
    });
    if (senders.sendAgent && n.deliveryKey) {
      await senders.sendAgent({
        deliveryKey: n.deliveryKey,
        viewingId: n.viewingId,
        jid: n.agentPersonalJid,
        text,
      });
    } else {
      await senders.sendToJid(n.agentPersonalJid, text);
    }
    return;
  }
  if (n.kind === 'agent_outcome_prompt') {
    if (!n.agentPersonalJid) return;
    const text = buildOutcomePrompt({
      locale: n.locale,
      when: whenText(n.startAtIso, n.agentTimezone, agentLocale),
      label: n.listingLabel ?? LISTING_LABEL_FALLBACK[agentLocale].listing,
      buyerName: n.buyerName,
    });
    if (senders.sendAgent && n.deliveryKey) {
      await senders.sendAgent({
        deliveryKey: n.deliveryKey,
        viewingId: n.viewingId,
        jid: n.agentPersonalJid,
        text,
      });
    } else {
      await senders.sendToJid(n.agentPersonalJid, text);
    }
    return;
  }
  // Buyer-facing: key copy + date off the buyer's chat locale, defaulting to
  // the agent locale when the buyer's locale is unknown.
  const buyerLocale = normalizeLocale(n.buyerLocale ?? n.locale);
  if (n.kind === 'buyer_decision') {
    const label = n.listingLabel ?? LISTING_LABEL_FALLBACK[buyerLocale].property;
    const when = whenText(n.startAtIso, n.agentTimezone, buyerLocale);
    const text =
      n.decision === 'cancelled'
        ? BUYER_CANCELLED_COPY[buyerLocale][n.cancelReason ?? 'listing_unavailable']({ when, label })
        : BUYER_DECISION_COPY[buyerLocale][n.decision]({ when, label }) +
          (n.decision === 'confirmed' && n.manageUrl
            ? MANAGE_LINK_COPY[buyerLocale](n.manageUrl)
            : '');
    await sendBuyerUnlessOptedOut(senders, {
      deliveryKey: `wa-viewing:${n.viewingId}:decision:${n.decision}`,
      conversationId: n.conversationId,
      buyerJid: n.buyerJid,
      text,
      listingId: n.listingId,
    });
    return;
  }
  if (n.kind === 'buyer_reminder') {
    const label = n.listingLabel ?? LISTING_LABEL_FALLBACK[buyerLocale].viewing;
    const text = BUYER_REMINDER_COPY[buyerLocale]({
      when: whenText(n.startAtIso, n.agentTimezone, buyerLocale),
      label,
    });
    await sendBuyerUnlessOptedOut(senders, {
      deliveryKey: `wa-viewing:${n.viewingId}:reminder:${n.startAtIso}`,
      conversationId: n.conversationId,
      buyerJid: n.buyerJid,
      text,
      listingId: n.listingId,
    });
  }
}
