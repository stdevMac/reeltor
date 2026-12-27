import { describe, expect, it } from 'vitest';
import type { Listing } from '@reeltor/db';
import { buildListingContext } from '../src/listing-context';

function makeListing(overrides: Partial<Listing> = {}): Listing {
  return {
    id: 'list-id',
    userId: 'user-id',
    orgId: null,
    slug: 'recoleta-3-amb',
    status: 'active',
    operationType: null,
    addressFull: 'Av. Santa Fe 1234, Recoleta',
    addressPublicPart: 'Recoleta, CABA',
    priceCents: 28_000_000,
    currency: 'USD',
    beds: 3,
    baths: 2,
    m2: 78,
    m2Covered: null,
    // Recoleta/CABA fixture → AR market (m²). Tests that need a sqft market
    // (US/UAE) override this explicitly.
    market: 'AR',
    fees: [],
    propertyType: null,
    neighborhood: null,
    parkingSpots: null,
    floor: null,
    age: null,
    orientation: null,
    disposition: null,
    amenities: ['gym', 'rooftop'],
    descriptionLong: 'High-floor 3-bedroom apartment.',
    notes: 'seller open to USD 270k cash',
    fieldVisibility: {},
    ownerReportEnabled: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Listing;
}

describe('buildListingContext', () => {
  it('never puts a location the agent marked private in the title', () => {
    const ctx = buildListingContext(
      makeListing({
        addressPublicPart: 'Av. Santa Fe 1200',
        neighborhood: 'Recoleta',
        propertyType: 'apartment',
        slug: 'depto-luminoso',
        fieldVisibility: { addressPublicPart: 'private', neighborhood: 'private' },
      }),
    );
    expect(ctx.title).not.toMatch(/Santa Fe|Recoleta/);
  });

  it('renders all default-public fields and omits addressFull (private by default)', () => {
    const ctx = buildListingContext(makeListing());
    expect(ctx.publicSummary).toContain('area: Recoleta, CABA');
    expect(ctx.publicSummary).not.toContain('address: Av. Santa Fe 1234');
    expect(ctx.publicSummary).toContain('price: USD 280.000');
    expect(ctx.publicSummary).toContain('beds: 3');
    expect(ctx.publicSummary).toContain('baths: 2');
    expect(ctx.publicSummary).toContain('m²: 78');
    expect(ctx.publicSummary).toContain('amenities: gym, rooftop');
    expect(ctx.publicSummary).toContain(
      'description: High-floor 3-bedroom apartment.',
    );
  });

  it('passes notes through privateNotes on the trusted WhatsApp channel (default)', () => {
    // The agent's own paired WhatsApp number is trusted grounding context — the
    // confidential notes are fed to the AI so it can reason on them (never
    // repeated to the buyer; the prompt + the runtime backstop enforce that).
    const ctx = buildListingContext(makeListing());
    expect(ctx.privateNotes).toBe('seller open to USD 270k cash');
    expect(ctx.publicSummary).not.toContain('USD 270k cash');
  });

  // CV-c (M5/L30): the public on-listing web chat is an anonymous third-party
  // LLM surface. Seller-confidential notes must NEVER be injected into the
  // prompt there — a prompt-injection bypass would leak them to a buyer. Gate
  // privateNotes by channel: suppressed on 'web', kept on the agent's WhatsApp.
  it('NEVER injects privateNotes on the public web channel (CV-c/M5/L30)', () => {
    const ctx = buildListingContext(makeListing(), 'es-AR', { channel: 'web' });
    expect(ctx.privateNotes).toBeNull();
    expect(ctx.publicSummary).not.toContain('USD 270k cash');
  });

  it('keeps privateNotes on an explicit whatsapp channel', () => {
    const ctx = buildListingContext(makeListing(), 'es-AR', { channel: 'whatsapp' });
    expect(ctx.privateNotes).toBe('seller open to USD 270k cash');
  });

  // The private notes are NEVER projected into publicSummary on any channel —
  // publicSummary is the only thing the model is told it may repeat verbatim.
  it('keeps notes out of publicSummary on every channel (CV-c/M5)', () => {
    for (const channel of ['whatsapp', 'web', undefined] as const) {
      const ctx = buildListingContext(makeListing(), 'es-AR', { channel });
      expect(ctx.publicSummary).not.toContain('USD 270k cash');
    }
  });

  it('honors per-listing overrides — making addressFull public', () => {
    const ctx = buildListingContext(
      makeListing({ fieldVisibility: { addressFull: 'public' } }),
    );
    expect(ctx.publicSummary).toContain('address: Av. Santa Fe 1234');
  });

  it('honors per-listing overrides — making priceCents private', () => {
    const ctx = buildListingContext(
      makeListing({ fieldVisibility: { priceCents: 'private' } }),
    );
    expect(ctx.publicSummary).not.toContain('price:');
  });

  it('falls back to "(no public details)" when everything is private', () => {
    const ctx = buildListingContext(
      makeListing({
        fieldVisibility: {
          addressFull: 'private',
          addressPublicPart: 'private',
          priceCents: 'private',
          beds: 'private',
          baths: 'private',
          m2: 'private',
          amenities: 'private',
          descriptionLong: 'private',
        },
      }),
    );
    expect(ctx.publicSummary).toBe('(no public details)');
  });

  it('uses a leak-proof title and NEVER falls back to the private addressFull', () => {
    // addressPublicPart wins when present.
    expect(buildListingContext(makeListing()).title).toBe('Recoleta, CABA');
    // With no public address, fall back to "<type> in <neighborhood>" — NOT
    // the private street address (regression: the AI used to speak addressFull
    // to the buyer in its opener).
    expect(
      buildListingContext(
        makeListing({
          addressPublicPart: null,
          neighborhood: 'Recoleta',
          propertyType: 'apartment',
        }),
      ).title,
    ).toBe('Apartment in Recoleta');
    // Even with only the private addressFull set, it must never leak it.
    const leaky = buildListingContext(
      makeListing({ addressPublicPart: null, neighborhood: null, propertyType: null }),
    ).title;
    expect(leaky).not.toContain('Av. Santa Fe 1234');
    expect(leaky).toBe('Recoleta 3 Amb'); // prettified slug, last resort
  });

  it('includes operationType when public and non-null', () => {
    const ctx = buildListingContext(makeListing({ operationType: 'sale' }));
    expect(ctx.publicSummary).toContain('operation: sale');
  });

  it('labels temporary operation as "temporary rental"', () => {
    const ctx = buildListingContext(makeListing({ operationType: 'temporary' }));
    expect(ctx.publicSummary).toContain('operation: temporary rental');
  });

  it('includes neighborhood when public', () => {
    const ctx = buildListingContext(makeListing({ neighborhood: 'Recoleta' }));
    expect(ctx.publicSummary).toContain('neighborhood: Recoleta');
  });

  it('includes propertyType when public', () => {
    const ctx = buildListingContext(makeListing({ propertyType: 'apartment' }));
    expect(ctx.publicSummary).toContain('property type: apartment');
  });

  it('includes m² covered when public', () => {
    const ctx = buildListingContext(makeListing({ m2Covered: 65 }));
    expect(ctx.publicSummary).toContain('m² covered: 65');
  });

  // ──────────────────────────────────────────────────────────────────────
  // FIX 5 — area unit follows the listing's market (m² for AR/BR, ft² for US/UAE)
  // ──────────────────────────────────────────────────────────────────────

  it('emits area in ft² (converted from stored m²) for a US listing', () => {
    // 78 m² → 839.585... ft² → rounded 840.
    const ctx = buildListingContext(makeListing({ market: 'US', m2: 78 }), 'en');
    expect(ctx.publicSummary).toContain('ft²: 840');
    expect(ctx.publicSummary).not.toContain('m²: 78');
    expect(ctx.areaUnit).toBe('ft²');
  });

  it('emits area in ft² for a UAE listing, including covered area', () => {
    const ctx = buildListingContext(
      makeListing({ market: 'UAE', m2: 100, m2Covered: 90 }),
      'en',
    );
    // 100 m² → 1076 ft², 90 m² → 969 ft².
    expect(ctx.publicSummary).toContain('ft²: 1076');
    expect(ctx.publicSummary).toContain('ft² covered: 969');
    expect(ctx.publicSummary).not.toContain('m²');
  });

  it('keeps m² for an AR listing (unchanged)', () => {
    const ctx = buildListingContext(makeListing({ market: 'AR', m2: 78 }), 'es-AR');
    expect(ctx.publicSummary).toContain('m²: 78');
    expect(ctx.areaUnit).toBe('m²');
  });

  it('defaults to m² when market is null (AR default)', () => {
    // A legacy/no-market row resolves to the AR default market (m²/ARS) — see
    // c40a7ebf "default market-less rows to AR, not US". No ft² conversion.
    const ctx = buildListingContext(makeListing({ market: null, m2: 78 }), 'en');
    expect(ctx.areaUnit).toBe('m²');
    expect(ctx.publicSummary).toContain('m²: 78');
  });

  it('includes parking, floor, orientation and disposition when set and public', () => {
    const ctx = buildListingContext(
      makeListing({
        parkingSpots: 2,
        floor: '7º',
        orientation: 'frente',
        disposition: 'al frente',
      }),
    );
    expect(ctx.publicSummary).toContain('parking: 2');
    expect(ctx.publicSummary).toContain('floor: 7º');
    expect(ctx.publicSummary).toContain('orientation: frente');
    expect(ctx.publicSummary).toContain('disposition: al frente');
  });

  it('omits operationType when fieldVisibility marks it private', () => {
    const ctx = buildListingContext(
      makeListing({
        operationType: 'sale',
        fieldVisibility: { operationType: 'private' },
      }),
    );
    expect(ctx.publicSummary).not.toContain('operation');
  });

  it('formats the USD price with Intl for the default es-AR locale', () => {
    const ctx = buildListingContext(
      makeListing({ priceCents: 28_000_000, currency: 'USD' }),
    );
    expect(ctx.publicSummary).toContain('USD');
    expect(ctx.publicSummary).toContain('280.000');
  });

  it('formats the USD price with comma grouping for the en locale', () => {
    const ctx = buildListingContext(
      makeListing({ priceCents: 28_000_000, currency: 'USD' }),
      'en',
    );
    expect(ctx.publicSummary).toContain('price: USD 280,000');
  });

  it('formats ARS expensas with a localized /mes suffix for es-AR when public', () => {
    const ctx = buildListingContext(makeListing({
      fees: [{ key: 'expensas', amountCents: 1500_00, currency: 'ARS', cadence: 'monthly' }],
    }));
    expect(ctx.publicSummary).toContain('expensas');
    expect(ctx.publicSummary).toContain('ARS');
    expect(ctx.publicSummary).toContain('/mes');
  });

  // ──────────────────────────────────────────────────────────────────────
  // Task 10 — formatFee uses each fee's own currency (not hardcoded ARS)
  // ──────────────────────────────────────────────────────────────────────

  it('emits each fee formatted with its own currency, not raw integers', () => {
    const listing = makeListing({
      priceCents: 120000,
      currency: 'USD',
      fees: [{ key: 'expensas', amountCents: 546000, currency: 'ARS', cadence: 'monthly' }],
    });
    const ctx = buildListingContext(listing, 'es-AR');
    expect(ctx.publicSummary).toContain('price: USD 1.200');
    expect(ctx.publicSummary).toContain('expensas: ARS 5.460/mes');
    expect(ctx.publicSummary).not.toContain('546000');
  });

  it('formats a BRL condominio fee with BRL, not ARS, and a localized /mês suffix', () => {
    const listing = makeListing({
      fees: [{ key: 'condominio', amountCents: 50000, currency: 'BRL', cadence: 'monthly' }],
    });
    const ctx = buildListingContext(listing, 'pt-BR');
    expect(ctx.publicSummary).toContain('condominio: BRL');
    expect(ctx.publicSummary).not.toContain('ARS');
    expect(ctx.publicSummary).toContain('/mês');
  });

  // ──────────────────────────────────────────────────────────────────────
  // Task A5 — age / antigüedad field
  // ──────────────────────────────────────────────────────────────────────

  it('includes age / antigüedad when age is public and non-null', () => {
    const ctx = buildListingContext(
      makeListing({
        age: '12 años',
        fieldVisibility: { age: 'public' },
      }),
    );
    expect(ctx.publicSummary).toContain('- age / antigüedad: 12 años');
  });

  it('omits age when age is null even if visibility is public', () => {
    const ctx = buildListingContext(
      makeListing({
        age: null,
        fieldVisibility: { age: 'public' },
      }),
    );
    expect(ctx.publicSummary).not.toContain('antigüedad');
  });

  it('omits age when visibility is private (default)', () => {
    const ctx = buildListingContext(
      makeListing({ age: '5 años' }),
      // no fieldVisibility override → default is private
    );
    expect(ctx.publicSummary).not.toContain('antigüedad');
  });
});

// ──────────────────────────────────────────────────────────────────────
// Rental requisitos in context
// ──────────────────────────────────────────────────────────────────────

describe('rental requisitos in context', () => {
  const rentListingFixture = makeListing({ operationType: 'rent' });

  it('renders the block for a rent listing using the agent default', () => {
    const ctx = buildListingContext(
      rentListingFixture,
      'es-AR',
      { agentRentalRequirements: { incomeMultiple: 3 } },
    );
    expect(ctx.rentalRequisitos).toContain('income requirement: 3x monthly rent');
  });

  it('listing override beats the agent default; sale listings get null', () => {
    const ctx = buildListingContext(
      { ...rentListingFixture, rentalRequirements: { incomeMultiple: 2 } },
      'es-AR',
      { agentRentalRequirements: { incomeMultiple: 3 } },
    );
    expect(ctx.rentalRequisitos).toContain('2x');
    expect(ctx.rentalRequisitos).not.toContain('3x');
    const sale = buildListingContext(
      { ...rentListingFixture, operationType: 'sale', rentalRequirements: { incomeMultiple: 2 } },
      'es-AR',
      { agentRentalRequirements: { incomeMultiple: 3 } },
    );
    expect(sale.rentalRequisitos).toBeNull();
  });
});
