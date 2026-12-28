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

describe('POST /api/listings/:id/flyer column select', () => {
  it('never loads listing notes or the full address into the handler', () => {
    const columns = selectFrom('listings');
    expect(columns).toContain('listings.id');
    expect(columns).toContain('listings.isSample');
    expect(columns).toContain('listings.market');
    expect(columns).toContain('listings.publicSlug');
    expect(columns).toContain('listings.priceCents');
    expect(columns).toContain('listings.currency');
    expect(columns).toContain('listings.addressPublicPart');
    expect(columns).toContain('listings.neighborhood');
    expect(columns).toContain('listings.propertyType');
    expect(columns).toContain('listings.slug');
    expect(columns).toContain('listings.beds');
    expect(columns).toContain('listings.baths');
    expect(columns).toContain('listings.m2');
    expect(columns).toContain('listings.descriptionLong');
    expect(columns).not.toContain('notes');
    expect(columns).not.toContain('addressFull');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(listings\)/);
  });

  it('never loads calendarFeedToken or voice sample from the profile', () => {
    const columns = selectFrom('agentProfile');
    expect(columns).toContain('agentProfile.market');
    expect(columns).toContain('agentProfile.displayName');
    // Buyers see what this makes, and that number is private.
    expect(columns).not.toContain('personalWhatsappE164');
    expect(route).toContain('loadWhatsappPairing(user.id)).publicE164');
    expect(columns).toContain('agentProfile.palette');
    expect(columns).not.toContain('calendarFeedToken');
    expect(columns).not.toContain('voiceSampleR2Key');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(agentProfile\)/);
  });

  it('never loads stripeCustomerId into the handler', () => {
    const columns = selectFrom('users');
    expect(columns).toContain('users.locale');
    expect(columns).toContain('users.email');
    expect(columns).not.toContain('stripeCustomerId');
    expect(columns).not.toContain('stripeSubscriptionId');
    expect(columns).not.toContain('hashedPassword');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(users\)/);
  });
});
