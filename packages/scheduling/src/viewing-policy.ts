import { formatSlotOffer, parseSlotChoice } from './offer';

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
  acceptsViewings: (listingId: string | null) => Promise<boolean>;
  timezone: (userId: string) => Promise<string>;
  computeOpenSlots: (userId: string) => Promise<{ startUtc: Date; endUtc: Date }[]>;
  lastOfferedSlots: (conversationId: string | null) => Promise<OfferedSlot[] | null>;
  rememberOffer: (conversationId: string | null, slots: OfferedSlot[]) => Promise<void>;
  requestViewing: (args: {
    userId: string; listingId: string | null; conversationId: string | null; buyerJid: string;
    startAt: Date; endAt: Date; holdExpiryHours: number; bufferMin: number;
  }) => Promise<{ ok: boolean }>;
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
}

export type ViewingPolicyDecision =
  | { kind: 'answer'; text: string; booked?: boolean }
  | { kind: 'escalate'; reason: 'no_open_slots'; text: string }
  | null;

export const MSG = {
  en: {
    noSlots: "I don't have any viewing times open right now, but I'll have the agent reach out.",
    offer: (l: string) => `Here are some times you can visit:\n${l}\nReply with the number that works.`,
    booked: "Booked tentatively. I'll confirm with the agent and come right back to you.",
    taken: 'That one just got taken. Here are fresh times:',
  },
  es: {
    noSlots: 'No tengo horarios de visita disponibles ahora, pero le aviso al agente para que te contacte.',
    offer: (l: string) => `Estos son algunos horarios para visitar:\n${l}\nRespondé con el número que te sirva.`,
    booked: 'Reservado de forma tentativa. Lo confirmo con el agente y te aviso enseguida.',
    taken: 'Ese horario se acaba de ocupar. Estos están libres:',
  },
  pt: {
    noSlots: 'Não tenho horários de visita disponíveis agora, mas vou avisar o corretor para entrar em contato.',
    offer: (l: string) => `Aqui estão alguns horários para visitar:\n${l}\nResponda com o número que funciona.`,
    booked: 'Reservado provisoriamente. Vou confirmar com o corretor e já te aviso.',
    taken: 'Esse horário acabou de ser ocupado. Estes estão livres:',
  },
};

export async function decideViewingPolicy(
  input: ViewingPolicyInput,
  deps: ViewingPolicyDeps,
): Promise<ViewingPolicyDecision> {
  // 0) An opt-out ("STOP", "baja", etc.) must always win — even when it starts
  // with a digit and we have a pending slot offer. Defer to the normal inbound
  // handler so it runs the real opt-out path (blocklist + ack).
  if (deps.detectOptOut(input.text)) return null;

  const m = MSG[deps.locale];

  // 1) Buyer replying with a number to a prior offer → book it.
  const offered = await deps.lastOfferedSlots(input.conversationId);
  if (offered && offered.length > 0) {
    const idx = parseSlotChoice(input.text, offered.length);
    if (idx !== null) {
      const pick = offered[idx]!;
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
      if (res.ok) return { kind: 'answer', text: m.booked, booked: true };
      const fresh = await offerSlots(input, deps, m.taken + '\n');
      return fresh ?? { kind: 'escalate', reason: 'no_open_slots', text: m.noSlots };
    }
  }

  // 2) New viewing intent → offer slots.
  if (deps.detectViewingIntent(input.text)) {
    if (!(await deps.acceptsViewings(input.listingId))) return null; // let normal AI/escalation handle it
    const offer = await offerSlots(input, deps, '');
    return offer ?? { kind: 'escalate', reason: 'no_open_slots', text: m.noSlots };
  }

  return null; // not a viewing turn — defer to the normal AI.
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
  await deps.rememberOffer(
    input.conversationId,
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
  return { kind: 'answer', text: prefix + MSG[deps.locale].offer(list) };
}
