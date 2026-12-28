import { describe, it, expect, vi } from 'vitest';
import {
  decideViewingPolicy,
  MSG,
  type ViewingPolicyDeps,
  type ViewingPolicyInput,
} from './viewing-policy';

const OFFER_START = '2026-06-08T17:00:00Z';
const OFFER_END = '2026-06-08T17:30:00Z';

function baseInput(overrides: Partial<ViewingPolicyInput> = {}): ViewingPolicyInput {
  return {
    userId: 'agent-1',
    buyerJid: 'buyer-1@s.whatsapp.net',
    conversationId: 'conv-1',
    listingId: 'listing-1',
    text: '1',
    ...overrides,
  };
}

/**
 * Deps for the numeric-reply (book-a-previously-offered-slot) path. The slot the
 * buyer picks is offered AND still in computeOpenSlots, so the only gate left is
 * acceptsViewings — which is what these tests exercise.
 */
const SLOT_2_START = '2026-06-08T17:30:00Z';
const SLOT_2_END = '2026-06-08T18:00:00Z';
const SLOT_3_START = '2026-06-08T18:00:00Z';
const SLOT_3_END = '2026-06-08T18:30:00Z';

function threeOpenSlots() {
  return [
    { startUtc: new Date(OFFER_START), endUtc: new Date(OFFER_END) },
    { startUtc: new Date(SLOT_2_START), endUtc: new Date(SLOT_2_END) },
    { startUtc: new Date(SLOT_3_START), endUtc: new Date(SLOT_3_END) },
  ];
}

function bookableDeps(overrides: Partial<ViewingPolicyDeps> = {}): ViewingPolicyDeps {
  return {
    detectViewingIntent: () => false,
    detectOptOut: () => false,
    detectVisitChange: () => false,
    pickedTimeIndex: (text, offered) => (Number(text) <= offered ? Number(text) - 1 : null),
    bookedVisit: async () => null,
    acceptsViewings: vi.fn(async () => true),
    timezone: vi.fn(async () => 'UTC'),
    computeOpenSlots: vi.fn(async () => threeOpenSlots()),
    openOffer: vi.fn(async () => ({
      slots: threeOpenSlots().map((s) => ({
        startAt: s.startUtc.toISOString(),
        endAt: s.endUtc.toISOString(),
      })),
      askedSince: false,
    })),
    listingName: vi.fn(async () => 'Palermo'),
    onOffer: vi.fn(),
    requestViewing: vi.fn(async () => ({ ok: true })),
    settings: vi.fn(async () => ({ holdExpiryHours: 24, slotLengthMin: 30, bufferMin: 0 })),
    locale: 'en',
    ...overrides,
  };
}

describe('decideViewingPolicy — numeric reply re-checks acceptsViewings', () => {
  it('gives the buyer the link to follow their request', async () => {
    const url = 'https://app.test/en/vi/abc';
    const decision = await decideViewingPolicy(
      baseInput(),
      bookableDeps({ requestViewing: async () => ({ ok: true, manageUrl: url }) }),
    );
    expect(decision).toMatchObject({ kind: 'answer', booked: true });
    expect(decision!.text).toContain(url);
  });

  it('does NOT book and returns the not-bookable path when the listing flipped to non-bookable inside the offer window', async () => {
    const requestViewing = vi.fn(async () => ({ ok: true }));
    const acceptsViewings = vi.fn(async () => false);
    const deps = bookableDeps({ acceptsViewings, requestViewing });

    const decision = await decideViewingPolicy(baseInput(), deps);

    // Mirrors step 2's non-bookable handling: defer to the normal AI/escalation.
    expect(decision).toBeNull();
    expect(acceptsViewings).toHaveBeenCalledWith('listing-1');
    expect(requestViewing).not.toHaveBeenCalled();
  });

  it('still books on the happy path when the listing is still bookable', async () => {
    const requestViewing = vi.fn(async () => ({ ok: true }));
    const acceptsViewings = vi.fn(async () => true);
    const deps = bookableDeps({ acceptsViewings, requestViewing });

    const decision = await decideViewingPolicy(baseInput(), deps);

    expect(decision).toEqual({ kind: 'answer', text: expect.any(String), booked: true });
    expect(acceptsViewings).toHaveBeenCalledWith('listing-1');
    expect(requestViewing).toHaveBeenCalledTimes(1);
  });

  it('does not book a pending offer when the reply starts with a digit but continues with listing facts', async () => {
    const requestViewing = vi.fn(async () => ({ ok: true }));
    const deps = bookableDeps({ requestViewing });

    for (const text of ['2 ambientes?', '1 baño', '3pm mejor']) {
      requestViewing.mockClear();
      const decision = await decideViewingPolicy(baseInput({ text }), deps);
      expect(requestViewing, text).not.toHaveBeenCalled();
      expect(decision?.kind === 'answer' && decision.booked, text).toBeFalsy();
    }
  });

  it('still books a bare clean pick against a pending offer', async () => {
    const requestViewing = vi.fn(async () => ({ ok: true }));
    const deps = bookableDeps({ requestViewing });
    const decision = await decideViewingPolicy(baseInput({ text: '2' }), deps);
    expect(decision).toEqual({ kind: 'answer', text: expect.any(String), booked: true });
    expect(requestViewing).toHaveBeenCalledTimes(1);
  });
});

describe('what the buyer reads', () => {
  it.each(['en', 'es', 'pt'] as const)('gives the real reason when they hold two visits already (%s)', async (locale) => {
    const onOffer = vi.fn();
    const requestViewing = vi.fn(async () => ({ ok: false, reason: 'buyer_holds_full' }));
    const out = await decideViewingPolicy(baseInput(), bookableDeps({ locale, requestViewing, onOffer }));
    expect(out).toEqual({ kind: 'answer', text: MSG[locale].waiting });
    expect(onOffer).not.toHaveBeenCalled();
  });

  it('passes a buyer on when the agent has too many open requests', async () => {
    const requestViewing = vi.fn(async () => ({ ok: false, reason: 'agent_holds_full' }));
    expect(await decideViewingPolicy(baseInput(), bookableDeps({ requestViewing }))).toMatchObject({
      kind: 'escalate',
    });
  });

  it.each([
    ['en', 'visit (Palermo)', 'tentatively (Palermo, '],
    ['es', 'visitar (Palermo)', 'tentativa (Palermo, '],
    ['pt', 'visitar (Palermo)', 'provisoriamente (Palermo, '],
  ] as const)('names the property and the time in %s', async (locale, offer, booked) => {
    const ask = { openOffer: async () => null, detectViewingIntent: () => true, locale };
    expect((await decideViewingPolicy(baseInput({ text: 'x' }), bookableDeps(ask)))!.text)
      .toContain(offer);
    expect((await decideViewingPolicy(baseInput(), bookableDeps({ locale })))!.text)
      .toContain(booked);
  });

  it('says nothing of a property the agent does not show', async () => {
    const deps = bookableDeps({
      openOffer: async () => null,
      detectViewingIntent: () => true,
      listingName: async () => null,
    });
    const out = await decideViewingPolicy(baseInput({ text: 'x' }), deps);
    expect(out!.text).toMatch(/^Here are some times you can visit:\n/);
  });

  it('offers again instead of booking when something was asked since', async () => {
    const requestViewing = vi.fn(async () => ({ ok: true }));
    const onOffer = vi.fn();
    const deps = bookableDeps({ requestViewing, onOffer });
    const { slots } = (await deps.openOffer(null, null))!;
    const out = await decideViewingPolicy(baseInput(), {
      ...deps,
      openOffer: async () => ({ slots, askedSince: true }),
    });
    expect(requestViewing).not.toHaveBeenCalled();
    expect(onOffer).toHaveBeenCalledWith(slots);
    expect(out!.text).toContain('1. ');
  });
});

describe('decideViewingPolicy — empty calendar', () => {
  it('escalates / notifies instead of a terminal agent-will-write with no side effect', async () => {
    const deps = bookableDeps({
      openOffer: vi.fn(async () => null),
      detectViewingIntent: () => true,
      computeOpenSlots: vi.fn(async () => []),
      requestViewing: vi.fn(async () => ({ ok: true })),
    });
    const decision = await decideViewingPolicy(
      baseInput({ text: 'quiero visitar' }),
      deps,
    );
    expect(decision).toEqual({
      kind: 'escalate',
      reason: 'no_open_slots',
      text: expect.any(String),
    });
    expect(deps.requestViewing).not.toHaveBeenCalled();
  });
});

describe('in-chat buyer copy', () => {
  it('keeps every in-chat buyer string free of em and en dashes', () => {
    const all = JSON.stringify(MSG);
    expect(all).not.toMatch(/[–—]/);
  });
});

describe('a visit they have already', () => {
  const startAt = new Date('2030-05-07T18:00:00Z');
  const about = (over: object) =>
    bookableDeps({
      openOffer: async () => null,
      detectViewingIntent: () => true,
      detectVisitChange: () => true,
      ...over,
    });

  it.each(['en', 'es', 'pt'] as const)('goes to the agent, with its time and link (%s)', async (locale) => {
    const onOffer = vi.fn();
    const bookedVisit = async () => ({ startAt, manageUrl: 'https://x.test/vi/abc' });
    const out = await decideViewingPolicy(baseInput({ text: 'x' }), about({ locale, bookedVisit, onOffer }));
    expect(out).toMatchObject({ kind: 'escalate', reason: 'visit_change' });
    expect(out!.text).toContain('https://x.test/vi/abc');
    expect(out!.text).toMatch(/7/);
    expect(onOffer).not.toHaveBeenCalled();
  });

  it.each([
    ['en', /not confirmed/, /Your visit is/],
    ['es', /todavía no la confirmó/, /Tu visita es/],
    ['pt', /ainda não confirmou/, /Sua visita é/],
  ] as const)('does not call a request a visit (%s)', async (locale, asked, booked) => {
    const say = async (status: string) =>
      (await decideViewingPolicy(
        baseInput({ text: 'x' }),
        about({ locale, bookedVisit: async () => ({ startAt, status }) }),
      ))!.text;
    expect(await say('pending')).toMatch(asked);
    expect(await say('pending')).not.toMatch(booked);
    expect(await say('confirmed')).toMatch(booked);
  });

  it('offers times when no visit is booked', async () => {
    expect(await decideViewingPolicy(baseInput({ text: 'x' }), about({}))).toMatchObject({ kind: 'answer' });
  });
});

describe('decideViewingPolicy — asks to see a home they already visit', () => {
  const startAt = new Date('2026-08-04T17:00:00Z');
  const again = (listingOfVisit: string) =>
    bookableDeps({
      openOffer: async () => null,
      detectViewingIntent: () => true,
      bookedVisit: async (_conversation, listing) => (listing === listingOfVisit ? { startAt } : null),
    });

  it('goes to the agent instead of booking a second visit', async () => {
    expect(await decideViewingPolicy(baseInput({ text: 'x' }), again('listing-1'))).toMatchObject({
      kind: 'escalate',
      reason: 'visit_change',
    });
  });

  it('offers times when the visit is to another home', async () => {
    expect(await decideViewingPolicy(baseInput({ text: 'x' }), again('listing-2'))).toMatchObject({
      kind: 'answer',
    });
  });
});
