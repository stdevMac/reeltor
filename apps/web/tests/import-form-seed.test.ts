/**
 * MEDIUM #16: an imported listing with no explicit currency seeds the form with
 * the MARKET's default currency (ARS for AR, AED for UAE), not a blanket USD.
 */
import { describe, it, expect } from 'vitest';
import { importPayloadToFormSeed } from '../src/app/[locale]/app/listings/new/_import-seed';

describe('importPayloadToFormSeed currency default (E9)', () => {
  it('falls back to the market default (AR → ARS), not USD', () => {
    const seed = importPayloadToFormSeed({
      listingMeta: { market: 'AR', price: '50.000.000' },
    });
    expect(seed?.currency).toBe('ARS');
  });

  it('respects an explicit payload currency', () => {
    const seed = importPayloadToFormSeed({
      listingMeta: { market: 'AR', currency: 'usd' },
    });
    expect(seed?.currency).toBe('USD');
  });

  it('UAE import with no currency seeds AED', () => {
    const seed = importPayloadToFormSeed({ listingMeta: { market: 'UAE' } });
    expect(seed?.currency).toBe('AED');
  });
});

describe('importPayloadToFormSeed currency without an import market', () => {
  it('uses the workspace market instead of the product default', () => {
    const payload = { listingMeta: { title: 'Flat', priceCents: 25000000 } };
    expect(
      importPayloadToFormSeed(payload, { workspaceMarket: 'BR' })?.currency,
    ).toBe('BRL');
  });
});

describe('importPayloadToFormSeed status at the active-listing cap', () => {
  const payload = { listingMeta: { market: 'AR', title: 'Depto Palermo' } };

  it('seeds active by default so imported inventory goes live', () => {
    expect(importPayloadToFormSeed(payload)?.status).toBe('active');
    expect(importPayloadToFormSeed(payload, { atListingCap: false })?.status)
      .toBe('active');
  });

  it('seeds draft at the cap instead of losing the paid-for scrape', () => {
    // The alternative — seeding active — bounces the whole import at submit
    // time and the agent has to re-key everything by hand.
    const seed = importPayloadToFormSeed(payload, { atListingCap: true });
    expect(seed?.status).toBe('draft');
    // Everything else still seeds: only the status changes.
    expect(seed?.title).toBe('Depto Palermo');
    expect(seed?.currency).toBe('ARS');
  });
});
