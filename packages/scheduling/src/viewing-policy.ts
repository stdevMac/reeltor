import { formatSlotOffer, formatVisitTime } from './offer';

/**
 * Channel-agnostic in-chat viewing booking policy, shared by the WhatsApp
 * runner and the public web chat. Moved here from apps/wa-runner so the web
 * listing-chat route can offer the agent's real open slots instead of
 * escalating every "when can I visit?" question.
 *
 * The text detectors live in @reeltor/conversation; they are INJECTED rather
 * than imported so this package doesn't grow a dependency on the conversation
 * package. Callers wire detectViewingIntent/detectOptOut from there.
 */

type ChatLocale = 'es' | 'en' | 'pt';
interface OfferedSlot { startAt: string; endAt: string }

export interface ViewingPolicyDeps {
  detectViewingIntent: (text: string) => boolean;
  detectOptOut: (text: string) => boolean;
  /** They call a visit off, move it, cannot come, or ask when it is. */
  detectVisitChange: (text: string) => boolean;
  /** The offered time a reply picks, counted from 0. */
  pickedTimeIndex: (text: string, offered: number) => number | null;
  /** The visit this buyer has ahead, to that listing if one is given, and the link to manage it. */
  bookedVisit: (
    conversationId: string | null,
    listingId?: string | null,
  ) => Promise<{ startAt: Date; status?: string; manageUrl?: string | null } | null>;
  acceptsViewings: (listingId: string | null) => Promise<boolean>;
  timezone: (userId: string) => Promise<string>;
  computeOpenSlots: (userId: string) => Promise<{ startUtc: Date; endUtc: Date }[]>;
  /** The times a number can still pick, see `openViewingOffer`. */
  openOffer: (
    conversationId: string | null,
    listingId: string | null,
  ) => Promise<{ slots: OfferedSlot[]; askedSince: boolean } | null>;
  /** How to call the listing, from what the agent shows; null when nothing. */
  listingName: (listingId: string | null) => Promise<string | null>;
  /** The reply offers these: the caller stores them with the message. */
  onOffer: (slots: OfferedSlot[]) => void;
  requestViewing: (args: {
    userId: string; listingId: string | null; conversationId: string | null; buyerJid: string;
    startAt: Date; endAt: Date; holdExpiryHours: number; bufferMin: number;
  }) => Promise<{ ok: boolean; reason?: string; manageUrl?: string | null }>;
  settings: (userId: string) => Promise<{ holdExpiryHours: number; slotLengthMin: number; bufferMin: number }>;
  locale: ChatLocale;
  /**
   * When true and flowOffer is provided, prefer the WhatsApp Flows slot picker
   * over the numbered list. A false return from flowOffer falls back to text.
   */
  flowEnabled?: boolean;
  flowOffer?: (
    slots: { startUtc: Date; endUtc: Date }[],
  ) => Promise<boolean>;
}

export interface ViewingPolicyInput {
  userId: string; buyerJid: string; conversationId: string | null; listingId: string | null; text: string;
  /** They ask to visit in words the detector does not know. */
  wantsToVisit?: boolean;
}

export type ViewingPolicyDecision =
  | { kind: 'answer'; text: string; booked?: boolean }
  | { kind: 'escalate'; reason: 'no_open_slots' | 'visit_change'; text: string }
  | null;

export const MSG = {
  en: {
    noSlots: "I don't have any viewing times open right now, but I'll have the agent reach out.",
    offer: (l: string, name: string) => `Here are some times you can visit${name && ` (${name})`}:\n${l}\nReply with the number that works.`,
    booked: (visit: string) => `Booked tentatively (${visit}). I'll confirm with the agent and come right back to you.`,
    manage: (url: string) => ` See or cancel your request here: ${url}`,
    taken: 'That one just got taken. Here are fresh times:',
    change: (when: string) => `Your visit is on ${when}. I've passed your message on to the agent, who will answer you about it.`,
    asked: (when: string) => `You asked for a visit on ${when}, and the agent has not confirmed it yet. I've passed your message on.`,
    waiting: 'I have not booked this one: you already have two visits waiting for the agent. I will write as soon as they answer.',
  },
  es: {
    noSlots: 'No tengo horarios de visita disponibles ahora, pero le aviso al agente para que te contacte.',
    offer: (l: string, name: string) => `Estos son algunos horarios para visitar${name && ` (${name})`}:\n${l}\nRespondé con el número que te sirva.`,
    booked: (visit: string) => `Reservado de forma tentativa (${visit}). Lo confirmo con el agente y te aviso enseguida.`,
    manage: (url: string) => ` Mirá o cancelá tu solicitud acá: ${url}`,
    taken: 'Ese horario se acaba de ocupar. Estos están libres:',
    change: (when: string) => `Tu visita es el ${when}. Le pasé tu mensaje al agente, que te va a responder.`,
    asked: (when: string) => `Pediste una visita para el ${when} y el agente todavía no la confirmó. Le pasé tu mensaje.`,
    waiting: 'Esta no la reservé: ya tenés dos visitas esperando la respuesta del agente. Te escribo apenas conteste.',
  },
  pt: {
    noSlots: 'Não tenho horários de visita disponíveis agora, mas vou avisar o corretor para entrar em contato.',
    offer: (l: string, name: string) => `Aqui estão alguns horários para visitar${name && ` (${name})`}:\n${l}\nResponda com o número que funciona.`,
    booked: (visit: string) => `Reservado provisoriamente (${visit}). Vou confirmar com o corretor e já te aviso.`,
    manage: (url: string) => ` Veja ou cancele seu pedido aqui: ${url}`,
    taken: 'Esse horário acabou de ser ocupado. Estes estão livres:',
    change: (when: string) => `Sua visita é em ${when}. Passei sua mensagem ao corretor, que vai responder.`,
    asked: (when: string) => `Você pediu uma visita para ${when} e o corretor ainda não confirmou. Passei sua mensagem.`,
    waiting: 'Esta eu não reservei: você já tem duas visitas esperando a resposta do corretor. Escrevo assim que ele responder.',
  },
};

export async function decideViewingPolicy(
  input: ViewingPolicyInput,
  deps: ViewingPolicyDeps,
): Promise<ViewingPolicyDecision> {
  const m = MSG[deps.locale];

  // 0) About a visit they have already: the agent's to settle, not a new one.
  // Callers have honored real opt-outs before; "Cancelar" alone may get here.
  if (deps.detectVisitChange(input.text)) {
    const change = await visitChange(input, deps);
    if (change) return change;
  }

  // 1) An opt-out ("STOP", "baja", etc.) must always win — even when it starts
  // with a digit and we have a pending slot offer. Defer to the normal inbound
  // handler so it runs the real opt-out path (blocklist + ack).
  if (deps.detectOptOut(input.text)) return null;

  // Buyer replying with a number to a prior offer → book it.
  const offered = await deps.openOffer(input.conversationId, input.listingId);
  let wantsToVisit = input.wantsToVisit || deps.detectViewingIntent(input.text);
  if (offered && offered.slots.length > 0) {
    const idx = deps.pickedTimeIndex(input.text, offered.slots.length);
    // The number may answer the later question: show the times again, book none.
    if (idx !== null && offered.askedSince) wantsToVisit = true;
    else if (idx !== null) {
      const pick = offered.slots[idx]!;
      // Re-check the listing is still bookable before holding a slot. The 60-min
      // offer window can outlive a status flip (sold/draft/rented/held) or an
      // acceptsViewings toggle, and neither computeOpenSlots (listing-agnostic)
      // nor requestViewing (slot overlap/buffer only) guards against that. Use
      // the SAME gate step 2 uses (active + acceptsViewings in the wa-runner
      // wiring); on a non-bookable listing, defer to the normal AI/escalation
      // exactly as step 2 does instead of booking.
      if (!(await deps.acceptsViewings(input.listingId))) return null;
      // Re-validate the picked slot against the agent's CURRENT open slots. The
      // 60-min-fresh offer + DB EXCLUDE overlap guard don't catch a slot that
      // fell below min-notice / horizon or was removed by a window edit since it
      // was offered. Mirrors the public booking route's isOpenSlot check
      // (computeOpenSlots, compared on the slot START instant). If it's gone,
      // re-offer fresh times instead of booking.
      const open = await deps.computeOpenSlots(input.userId);
      const pickMs = new Date(pick.startAt).getTime();
      if (!open.some((s) => s.startUtc.getTime() === pickMs)) {
        const fresh = await offerSlots(input, deps, m.taken + '\n');
        return fresh ?? { kind: 'escalate', reason: 'no_open_slots', text: m.noSlots };
      }
      const settings = await deps.settings(input.userId);
      const res = await deps.requestViewing({
        userId: input.userId,
        listingId: input.listingId,
        conversationId: input.conversationId,
        buyerJid: input.buyerJid,
        startAt: new Date(pick.startAt),
        endAt: new Date(pick.endAt),
        holdExpiryHours: settings.holdExpiryHours,
        // M13: thread the agent's travel buffer so requestViewing rejects a hold
        // that lands within bufferMin of an already-booked viewing (the DB
        // EXCLUDE constraint only blocks raw overlap). Mirrors the public
        // booking route.
        bufferMin: settings.bufferMin,
      });
      if (res.ok) {
        const manage = res.manageUrl ? m.manage(res.manageUrl) : '';
        const visit = [
          await deps.listingName(input.listingId),
          formatVisitTime(new Date(pick.startAt), {
            timezone: await deps.timezone(input.userId),
            locale: deps.locale,
          }),
        ].filter(Boolean);
        return { kind: 'answer', text: m.booked(visit.join(', ')) + manage, booked: true };
      }
      // Neither has to do with the time, so offering others would only repeat it.
      if (res.reason === 'buyer_holds_full') return { kind: 'answer', text: m.waiting };
      if (res.reason === 'agent_holds_full') {
        return { kind: 'escalate', reason: 'no_open_slots', text: m.noSlots };
      }
      const fresh = await offerSlots(input, deps, m.taken + '\n');
      return fresh ?? { kind: 'escalate', reason: 'no_open_slots', text: m.noSlots };
    }
  }

  // 2) New viewing intent → offer slots.
  if (wantsToVisit) {
    // "Can I see it on Friday?" with a visit to it on Thursday: two bookings of
    // the same home are not what they want.
    if (input.listingId) {
      const change = await visitChange(input, deps, input.listingId);
      if (change) return change;
    }
    if (!(await deps.acceptsViewings(input.listingId))) return null; // let normal AI/escalation handle it
    const offer = await offerSlots(input, deps, '');
    return offer ?? { kind: 'escalate', reason: 'no_open_slots', text: m.noSlots };
  }

  return null; // not a viewing turn — defer to the normal AI.
}

/** Hands a visit they have to the agent; null when there is none. */
async function visitChange(
  input: ViewingPolicyInput,
  deps: ViewingPolicyDeps,
  listingId?: string,
): Promise<ViewingPolicyDecision> {
  const visit = await deps.bookedVisit(input.conversationId, listingId);
  if (!visit) return null;
  const m = MSG[deps.locale];
  const when = formatVisitTime(visit.startAt, {
    timezone: await deps.timezone(input.userId),
    locale: deps.locale,
  });
  const manage = visit.manageUrl ? m.manage(visit.manageUrl) : '';
  return { kind: 'escalate', reason: 'visit_change', text: (visit.status === 'pending' ? m.asked(when) : m.change(when)) + manage };
}

/**
 * M13: greedily keep slots so consecutive kept slots clear `bufferMin`. Input
 * is assumed start-ascending (computeOpenSlots returns slots in time order).
 */
function spaceByBuffer(
  slots: { startUtc: Date; endUtc: Date }[],
  bufferMin: number,
): { startUtc: Date; endUtc: Date }[] {
  const bufferMs = Math.max(0, bufferMin) * 60_000;
  if (bufferMs === 0) return slots;
  const kept: { startUtc: Date; endUtc: Date }[] = [];
  let lastEnd = -Infinity;
  for (const s of slots) {
    if (s.startUtc.getTime() - lastEnd >= bufferMs) {
      kept.push(s);
      lastEnd = s.endUtc.getTime();
    }
  }
  return kept;
}

async function offerSlots(
  input: ViewingPolicyInput,
  deps: ViewingPolicyDeps,
  prefix: string,
): Promise<ViewingPolicyDecision> {
  const slots = await deps.computeOpenSlots(input.userId);
  if (slots.length === 0) return null;
  const { bufferMin } = await deps.settings(input.userId);
  const tz = await deps.timezone(input.userId);
  // M13: de-cluster offered slots so any two we offer clear the agent's travel
  // buffer. computeOpenSlots already drops slots within bufferMin of an existing
  // BOOKED viewing, but two as-yet-unbooked open slots can still be back-to-back
  // (or within bufferMin of each other); offering both would let a buyer book a
  // pair that leaves zero buffer. Greedily keep a slot only if it clears
  // bufferMin from the last KEPT slot's end.
  const spaced = spaceByBuffer(slots, bufferMin);
  // Flows can show more slots than a text list; keep the numbered path at 3.
  const flowSlots = spaced.slice(0, 20);
  const top = spaced.slice(0, 3);
  deps.onOffer(
    top.map((s) => ({ startAt: s.startUtc.toISOString(), endAt: s.endUtc.toISOString() })),
  );
  if (deps.flowEnabled && deps.flowOffer && !prefix) {
    try {
      const sent = await deps.flowOffer(flowSlots);
      if (sent) return { kind: 'answer', text: '' };
    } catch {
      // Fall through to numbered list.
    }
  }
  const list = formatSlotOffer(top, { timezone: tz, locale: deps.locale });
  const name = (await deps.listingName(input.listingId)) ?? '';
  return { kind: 'answer', text: prefix + MSG[deps.locale].offer(list, name) };
}
