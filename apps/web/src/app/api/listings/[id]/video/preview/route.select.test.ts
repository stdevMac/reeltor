import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const route = readFileSync(resolve(__dirname, 'route.ts'), 'utf8');

function selectFrom(table: string): string {
  const match = route.match(
    new RegExp(`\\.select\\(\\{([\\s\\S]*?)\\}\\)\\s*\\n\\s*\\.from\\(${table}\\)`),
  );
  expect(match, `missing .select({...}).from(${table})`).not.toBeNull();
  return match![1];
}

describe('POST /api/listings/:id/video/preview column select', () => {
  it('never loads listing notes into the overlay preview handler', () => {
    const columns = selectFrom('listings');
    expect(columns).toContain('listings.id');
    expect(columns).toContain('listings.isSample');
    expect(columns).toContain('listings.addressPublicPart');
    expect(columns).not.toContain('listings.addressFull');
    expect(columns).toContain('listings.priceCents');
    expect(columns).toContain('listings.currency');
    expect(columns).toContain('listings.market');
    expect(columns).toContain('listings.beds');
    expect(columns).toContain('listings.baths');
    expect(columns).toContain('listings.m2');
    expect(columns).not.toContain('notes');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(listings\)/);
  });

  it('never loads classification claim or provider tokens from photos', () => {
    const columns = selectFrom('listingPhotos');
    expect(columns).toContain('listingPhotos.r2Key');
    expect(columns).toContain('listingPhotos.touchedUpR2Key');
    expect(columns).not.toContain('classificationClaimToken');
    expect(columns).not.toContain('classificationProviderAttemptToken');
    expect(columns).not.toContain('classificationProviderResult');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(listingPhotos\)/);
  });

  it('never loads calendarFeedToken or voice sample from the profile', () => {
    const columns = selectFrom('agentProfile');
    expect(columns).toContain('agentProfile.displayName');
    // Buyers see what this makes, and that number is private.
    expect(columns).not.toContain('personalWhatsappE164');
    expect(route).toContain('loadWhatsappPairing(user.id)).publicE164');
    expect(columns).toContain('agentProfile.palette');
    expect(columns).toContain('agentProfile.closingCardTemplate');
    expect(columns).not.toContain('calendarFeedToken');
    expect(columns).not.toContain('voiceSampleR2Key');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(agentProfile\)/);
  });
});
