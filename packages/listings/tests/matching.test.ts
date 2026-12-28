import { describe, it, expect } from 'vitest';
import type { Lead, Listing } from '@reeltor/db';
import {
  buildFirstTouchDraft,
  pickFirstTouchLocale,
  scoreLeadAgainstListing,
  summarizeMatchReason,
} from '../src/matching';

function makeListing(over: Partial<Listing> = {}): Listing {
  return {
    id: 'l1',
    userId: 'u1',
    slug: 'recoleta-3-amb',
    status: 'active',
    addressFull: 'Av. Santa Fe 1234, Recoleta, CABA',
    addressPublicPart: 'Recoleta, CABA',
    priceCents: 28_000_000,
    currency: 'USD',
    beds: 3,
    baths: 2,
    m2: 78,
    amenities: [],
    descriptionLong: null,
    notes: null,
    fieldVisibility: {},
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as Listing;
}

function makeLead(over: Partial<Lead> = {}): Lead {
  return {
    id: 'le1',
    userId: 'u1',
    conversationId: null,
    buyerJid: '5491122222222@s.whatsapp.net',
    state: 'qualified',
    preferences: {},
    lastUpdatedAt: new Date(),
    createdAt: new Date(),
    ...over,
  } as Lead;
}

describe('scoreLeadAgainstListing', () => {
  it('rewards listings inside the lead budget with full 40 pts', () => {
    const listing = makeListing({ priceCents: 280_000_00 });
    const lead = makeLead({
      preferences: { budgetMinUsd: 250_000, budgetMaxUsd: 320_000 },
    });
    const score = scoreLeadAgainstListing(listing, lead);
    expect(score.budget).toBe(40);
  });

  it('docks budget proportionally when listing is just above max', () => {
    const listing = makeListing({ priceCents: 340_000_00 });
    const lead = makeLead({
      preferences: { budgetMinUsd: 250_000, budgetMaxUsd: 320_000 },
    });
    const score = scoreLeadAgainstListing(listing, lead);
    // listing 20k above max, tolerance ~80k → ~75% of the 40 pts.
    expect(score.budget).toBeGreaterThan(20);
    expect(score.budget).toBeLessThanOrEqual(35);
  });

  it('zeros budget when listing is far above the max', () => {
    const listing = makeListing({ priceCents: 600_000_00 });
    const lead = makeLead({
      preferences: { budgetMinUsd: 200_000, budgetMaxUsd: 250_000 },
    });
    expect(scoreLeadAgainstListing(listing, lead).budget).toBe(0);
  });

  // ── Currency-aware budget (FIX 2) ──────────────────────────────────────
  // Native budgets (budgetNativeMin/Max + budgetCurrency) must be compared in
  // the listing's own currency, not assumed-USD. The legacy budgetMinUsd/Max
  // path may ONLY be used when the listing currency is USD.

  it('scores an AR (ARS) listing against a matching native ARS budget', () => {
    const listing = makeListing({
      currency: 'ARS',
      priceCents: 120_000_000_00, // ARS 120,000,000
    });
    const lead = makeLead({
      preferences: {
        budgetCurrency: 'ARS',
        budgetNativeMin: 100_000_000,
        budgetNativeMax: 140_000_000,
      },
    });
    expect(scoreLeadAgainstListing(listing, lead).budget).toBe(40);
  });

  it('docks an AR (ARS) listing above the native ARS budget ceiling', () => {
    const listing = makeListing({
      currency: 'ARS',
      priceCents: 200_000_000_00, // far above max
    });
    const lead = makeLead({
      preferences: {
        budgetCurrency: 'ARS',
        budgetNativeMin: 100_000_000,
        budgetNativeMax: 140_000_000,
      },
    });
    expect(scoreLeadAgainstListing(listing, lead).budget).toBe(0);
  });

  it('scores a BR (BRL) listing against a matching native BRL budget', () => {
    const listing = makeListing({
      currency: 'BRL',
      priceCents: 1_500_000_00, // BRL 1,500,000
    });
    const lead = makeLead({
      preferences: {
        budgetCurrency: 'BRL',
        budgetNativeMin: 1_200_000,
        budgetNativeMax: 1_800_000,
      },
    });
    expect(scoreLeadAgainstListing(listing, lead).budget).toBe(40);
  });

  it('uses USD budget for a USD listing', () => {
    const listing = makeListing({ currency: 'USD', priceCents: 280_000_00 });
    const lead = makeLead({
      preferences: { budgetMinUsd: 250_000, budgetMaxUsd: 320_000 },
    });
    expect(scoreLeadAgainstListing(listing, lead).budget).toBe(40);
  });

  it('does NOT compare USD budget against a non-USD listing — returns a neutral budget', () => {
    // ARS listing, buyer only quoted a USD budget. We have no FX, so the old
    // code spuriously compared USD-cents to ARS-cents (always 0). The neutral
    // signal must be > 0 (don't drop the lead) yet < the "budget fit" threshold.
    const listing = makeListing({ currency: 'ARS', priceCents: 120_000_000_00 });
    const lead = makeLead({
      preferences: { budgetMinUsd: 250_000, budgetMaxUsd: 320_000 },
    });
    const budget = scoreLeadAgainstListing(listing, lead).budget;
    expect(budget).toBeGreaterThan(0);
    expect(budget).toBeLessThan(30);
  });

  it('goes by the dollar fields the agent edits when a dollar budget is noted twice', () => {
    const listing = makeListing({ currency: 'USD', priceCents: 280_000_00 });
    const usd = { budgetCurrency: 'USD', budgetMinUsd: 250_000, budgetMaxUsd: 300_000 };
    expect(
      scoreLeadAgainstListing(
        listing,
        makeLead({ preferences: { ...usd, budgetNativeMin: 90_000, budgetNativeMax: 100_000 } }),
      ),
    ).toEqual(scoreLeadAgainstListing(listing, makeLead({ preferences: usd })));
  });

  it('returns a neutral budget when native currency differs from the listing currency', () => {
    // Buyer quoted a BRL budget, listing is in ARS — different currencies, no FX.
    const listing = makeListing({ currency: 'ARS', priceCents: 120_000_000_00 });
    const lead = makeLead({
      preferences: {
        budgetCurrency: 'BRL',
        budgetNativeMin: 1_200_000,
        budgetNativeMax: 1_800_000,
      },
    });
    const budget = scoreLeadAgainstListing(listing, lead).budget;
    expect(budget).toBeGreaterThan(0);
    expect(budget).toBeLessThan(30);
  });

  it('treats a neutral budget as "unknown", not a strong fit, in summarizeMatchReason', () => {
    const listing = makeListing({ currency: 'ARS', priceCents: 120_000_000_00 });
    const lead = makeLead({
      preferences: { budgetMinUsd: 250_000, budgetMaxUsd: 320_000 },
    });
    const breakdown = scoreLeadAgainstListing(listing, lead);
    // The neutral budget must NOT register as a strong budget fit in English.
    expect(summarizeMatchReason(breakdown, 'en') ?? '').not.toContain('fits the budget');
  });

  it('returns 0 budget when the lead set no budget at all', () => {
    const listing = makeListing({ currency: 'ARS', priceCents: 120_000_000_00 });
    const lead = makeLead({ preferences: {} });
    expect(scoreLeadAgainstListing(listing, lead).budget).toBe(0);
  });

  it('rewards exact bed match and partial bed match', () => {
    const listing = makeListing({ beds: 3 });
    const exact = scoreLeadAgainstListing(
      listing,
      makeLead({ preferences: { beds: 3 } }),
    );
    expect(exact.beds).toBe(15);
    const off = scoreLeadAgainstListing(
      listing,
      makeLead({ preferences: { beds: 2 } }),
    );
    expect(off.beds).toBe(8);
    const far = scoreLeadAgainstListing(
      listing,
      makeLead({ preferences: { beds: 5 } }),
    );
    expect(far.beds).toBe(0);
  });

  it('matches neighborhood by substring (case-insensitive)', () => {
    const listing = makeListing({
      addressPublicPart: 'Palermo, CABA',
      addressFull: 'Av. Honduras 5555, Palermo, CABA',
    });
    const lead = makeLead({
      preferences: { neighborhoods: ['palermo', 'recoleta'] },
    });
    expect(scoreLeadAgainstListing(listing, lead).neighborhood).toBe(15);
  });

  it('does not reward neighborhood when the lead is silent', () => {
    const listing = makeListing();
    const lead = makeLead({ preferences: {} });
    expect(scoreLeadAgainstListing(listing, lead).neighborhood).toBe(0);
  });

  it('rewards recent leads more than stale ones', () => {
    const listing = makeListing();
    const fresh = makeLead({ lastUpdatedAt: new Date() });
    const week = makeLead({
      lastUpdatedAt: new Date(Date.now() - 10 * 86400_000),
    });
    const stale = makeLead({
      lastUpdatedAt: new Date(Date.now() - 120 * 86400_000),
    });
    expect(scoreLeadAgainstListing(listing, fresh).recency).toBe(10);
    expect(scoreLeadAgainstListing(listing, week).recency).toBe(6);
    expect(scoreLeadAgainstListing(listing, stale).recency).toBe(0);
  });

  it('gives qualified leads 10 pts and soft leads 4 pts', () => {
    const listing = makeListing();
    const q = makeLead({ state: 'qualified' });
    const s = makeLead({ state: 'soft' });
    expect(scoreLeadAgainstListing(listing, q).qualified).toBe(10);
    expect(scoreLeadAgainstListing(listing, s).qualified).toBe(4);
  });

  it('total never exceeds 100', () => {
    const listing = makeListing();
    const lead = makeLead({
      state: 'qualified',
      preferences: {
        budgetMinUsd: 260_000,
        budgetMaxUsd: 300_000,
        beds: 3,
        baths: 2,
        neighborhoods: ['Recoleta'],
      },
    });
    const score = scoreLeadAgainstListing(listing, lead);
    expect(score.total).toBeLessThanOrEqual(100);
    expect(score.total).toBeGreaterThanOrEqual(85);
  });
});

it('scores half a bath as near to both whole numbers', () => {
  const points = (wish: number) =>
    [1, 2, 3].map(
      (baths) =>
        scoreLeadAgainstListing(makeListing({ baths }), makeLead({ preferences: { baths: wish } })).baths,
    );
  expect(points(2)).toEqual([5, 10, 5]);
  expect(points(2.5)).toEqual([0, 8, 8]);
});

describe('pickFirstTouchLocale', () => {
  it('prefers a supported agent language', () => {
    expect(pickFirstTouchLocale(['es-AR', 'en'], null)).toBe('es-AR');
    expect(pickFirstTouchLocale(['pt-BR'], null)).toBe('pt-BR');
    expect(pickFirstTouchLocale(['en'], null)).toBe('en');
  });

  it('falls back to buyer locale when agent declares none we support', () => {
    expect(pickFirstTouchLocale([], 'pt-BR')).toBe('pt-BR');
    expect(pickFirstTouchLocale(['fr'], 'es-AR')).toBe('es-AR');
  });

  it('maps loose buyer locale prefixes', () => {
    expect(pickFirstTouchLocale([], 'es')).toBe('es-AR');
    expect(pickFirstTouchLocale([], 'pt')).toBe('pt-BR');
  });

  it('defaults to en for unsupported / missing inputs', () => {
    expect(pickFirstTouchLocale([], null)).toBe('en');
    expect(pickFirstTouchLocale(['de'], 'fr')).toBe('en');
  });
});

describe('buildFirstTouchDraft', () => {
  const baseInput = {
    agentDisplayName: 'Camila',
    listingHeadline: 'Recoleta, 3 amb.',
    reason: null as string | null,
    agentLanguages: ['es-AR'] as string[],
    buyerLocale: 'es-AR' as string | null,
  };

  it('produces a Spanish draft when agent speaks es-AR', () => {
    const text = buildFirstTouchDraft(baseInput);
    expect(text).toContain('Hola');
    expect(text).toContain('Camila');
    expect(text).toContain('Recoleta, 3 amb.');
    expect(text).toContain('Querés');
  });

  it('produces a Portuguese draft when agent speaks pt-BR', () => {
    const text = buildFirstTouchDraft({
      ...baseInput,
      agentLanguages: ['pt-BR'],
      buyerLocale: null,
    });
    expect(text).toContain('Oi');
    expect(text).toContain('Camila');
    expect(text).toContain('imóvel');
  });

  it('produces an English draft when no supported language matches', () => {
    const text = buildFirstTouchDraft({
      ...baseInput,
      agentLanguages: ['fr'],
      buyerLocale: 'fr',
    });
    expect(text).toContain('Hi');
    expect(text).toContain('Camila');
  });

  it('includes the reason in parentheses when provided', () => {
    const text = buildFirstTouchDraft({
      ...baseInput,
      reason: 'budget fit',
    });
    expect(text).toContain('(budget fit)');
  });

  it('omits the reason cleanly when null', () => {
    const text = buildFirstTouchDraft(baseInput);
    expect(text).not.toContain('(');
    expect(text).not.toContain('null');
  });
});

describe('summarizeMatchReason', () => {
  const strong = {
    budget: 40,
    beds: 15,
    baths: 0,
    neighborhood: 15,
    recency: 10,
    qualified: 10,
    total: 90,
  };

  it('returns null when no signal is strong enough', () => {
    expect(
      summarizeMatchReason(
        { budget: 0, beds: 0, baths: 0, neighborhood: 0, recency: 5, qualified: 10, total: 15 },
        'en',
      ),
    ).toBeNull();
  });

  it('concatenates strong signals in English', () => {
    expect(summarizeMatchReason(strong, 'en')).toBe(
      'fits the budget, matches the bedrooms, is in the neighborhood',
    );
  });

  it('speaks es-AR', () => {
    expect(summarizeMatchReason(strong, 'es-AR')).toBe(
      'entra en el presupuesto, coincide en ambientes, esta en la zona',
    );
  });

  it('speaks pt-BR', () => {
    expect(summarizeMatchReason(strong, 'pt-BR')).toBe(
      'cabe no orcamento, bate nos quartos, fica no bairro',
    );
  });

  it('never emits an English fragment for a non-English locale', () => {
    for (const locale of ['es-AR', 'pt-BR'] as const) {
      const reason = summarizeMatchReason(strong, locale) ?? '';
      expect(reason).not.toContain('budget fit');
      expect(reason).not.toContain('match');
    }
  });
});

describe('neighborhood signal sources', () => {
  it('reads the structured neighborhood when the address does not name the area', () => {
    const listing = makeListing({
      addressPublicPart: 'Av. Santa Fe 3200',
      addressFull: 'Av. Santa Fe 3200, 4B',
      neighborhood: 'Palermo',
    });
    const lead = makeLead({ preferences: { neighborhoods: ['Palermo'] } });
    expect(scoreLeadAgainstListing(listing, lead).neighborhood).toBe(15);
  });

  it('ignores accents on either side', () => {
    const listing = makeListing({
      addressPublicPart: null,
      addressFull: 'x',
      neighborhood: 'Núñez',
    });
    const lead = makeLead({ preferences: { neighborhoods: ['nunez'] } });
    expect(scoreLeadAgainstListing(listing, lead).neighborhood).toBe(15);
  });
});
