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
    const payload = { listingMeta: { title: 'Flat' } };
    expect(
      importPayloadToFormSeed(payload, { workspaceMarket: 'BR' })?.currency,
    ).toBe('BRL');
  });

  it('leaves the currency of a price empty when the page names neither it nor its market', () => {
    const payload = { listingMeta: { title: 'Flat', priceCents: 25000000 } };
    expect(
      importPayloadToFormSeed(payload, { workspaceMarket: 'BR' })?.currency,
    ).toBeUndefined();
  });
});

describe('importPayloadToFormSeed currency of pasted text', () => {
  it('stays empty when the text has a price in an unclear currency', () => {
    const listingMeta = { market: 'US', priceCents: 500000000 };
    expect(importPayloadToFormSeed({ source: 'paste_text', listingMeta })?.currency).toBeUndefined();
    expect(
      importPayloadToFormSeed({ source: 'paste_text', listingMeta: { market: 'US' } })?.currency,
    ).toBe('USD');
  });
});

describe('importPayloadToFormSeed title', () => {
  it('is never made from the private address', () => {
    const address = 'Av. Santa Fe 1234, Piso 5 B';
    const bare = importPayloadToFormSeed({ listingMeta: { address } });
    expect(bare?.title).toBeNull();
    expect(bare?.addressFull).toBe(address);
    const placed = importPayloadToFormSeed(
      { listingMeta: { address, propertyType: 'apartment', neighborhood: 'Palermo' } },
      { locale: 'es-AR' },
    );
    expect(placed?.title).toBe('Departamento en Palermo');
  });

  it('is cut to what the form accepts', () => {
    const seed = importPayloadToFormSeed({ listingMeta: { title: 'x'.repeat(300) } });
    expect(seed?.title).toHaveLength(200);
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
