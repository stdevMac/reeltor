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
    acceptsViewings: vi.fn(async () => true),
    timezone: vi.fn(async () => 'UTC'),
    computeOpenSlots: vi.fn(async () => threeOpenSlots()),
    lastOfferedSlots: vi.fn(async () =>
      threeOpenSlots().map((s) => ({
        startAt: s.startUtc.toISOString(),
        endAt: s.endUtc.toISOString(),
      })),
    ),
    rememberOffer: vi.fn(async () => {}),
    requestViewing: vi.fn(async () => ({ ok: true })),
    settings: vi.fn(async () => ({ holdExpiryHours: 24, slotLengthMin: 30, bufferMin: 0 })),
    locale: 'en',
    ...overrides,
  };
}

describe('decideViewingPolicy — numeric reply re-checks acceptsViewings', () => {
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

describe('decideViewingPolicy — empty calendar', () => {
  it('escalates / notifies instead of a terminal agent-will-write with no side effect', async () => {
    const deps = bookableDeps({
      lastOfferedSlots: vi.fn(async () => null),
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
