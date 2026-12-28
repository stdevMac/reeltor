import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db, agentProfile, users, whatsappSessions, invalidateSettingsCache } from '@reeltor/db';
import { eq } from 'drizzle-orm';

const ensured = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock('@/lib/ensure-user', () => ({ ensureUser: () => Promise.resolve(ensured.user) }));
vi.mock('@/lib/sample-listing-seeder', () => ({ seedSilent: vi.fn(() => Promise.resolve()) }));
vi.mock('@/lib/funnel-events', () => ({ recordFunnelEventOnce: vi.fn(() => Promise.resolve()) }));

import { runInterview } from '@/app/[locale]/app/onboarding/interview/_actions';

async function seedUser() {
  const [u] = await db.insert(users)
    .values({ email: `iv-${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  ensured.user = { id: u!.id };
  return u!;
}

describe('runInterview (Task 6)', () => {
  beforeEach(async () => { await db.delete(users); });

  it('persists name/focus/where/languages and infers AR market from a zonaprop link', async () => {
    const u = await seedUser();
    const res = await runInterview({
      displayName: 'Camila Rossi',
      focus: 'listing_side',
      specialty: 'Apartments',
      city: 'Palermo',
      languages: ['es-AR'],
      personalWhatsappE164: '+5491133334444',
      listingUrl: 'https://www.zonaprop.com.ar/propiedades/depto-palermo-123.html',
      locale: 'es-AR',
    });
    expect(res.ok).toBe(true);
    const [row] = await db.select().from(agentProfile).where(eq(agentProfile.userId, u.id));
    expect(row!.displayName).toBe('Camila Rossi');
    expect(row!.focus).toBe('listing_side');
    expect(row!.city).toBe('Palermo');
    expect(row!.market).toBe('AR');
    expect(row!.languages).toContain('es-AR');
    expect(row!.personalWhatsappE164).toBe('+5491133334444');
    expect(row!.onboardingListingUrl).toContain('zonaprop');
    expect(row!.slug).toMatch(/^camila-rossi/);
  });

  it('defaults languages and market from locale when no URL given', async () => {
    const u = await seedUser();
    const res = await runInterview({
      displayName: 'Bob',
      focus: 'buyer_side',
      city: 'Austin',
      languages: [],
      personalWhatsappE164: '+12125550178',
      locale: 'en',
    });
    expect(res.ok).toBe(true);
    const [row] = await db.select().from(agentProfile).where(eq(agentProfile.userId, u.id));
    expect(row!.languages).toEqual(['en']);
    expect(row!.market).toBe('US');
  });

  it('prefers a recognized city market over the browsing locale when no URL is given', async () => {
    const u = await seedUser();
    const res = await runInterview({
      displayName: 'Lucia Torres',
      focus: 'listing_side',
      city: 'Buenos Aires',
      languages: ['en'],
      personalWhatsappE164: '+5491133334444',
      locale: 'en',
    });
    expect(res.ok).toBe(true);
    const [row] = await db.select().from(agentProfile).where(eq(agentProfile.userId, u.id));
    expect(row!.market).toBe('AR');
    expect(row!.city).toBe('Buenos Aires');
  });

  it('rejects the first-run interview without a personal WhatsApp number when WhatsApp is enabled', async () => {
    const prev = process.env.WA_TRANSPORT;
    process.env.WA_TRANSPORT = 'meta-cloud';
    invalidateSettingsCache();
    try {
      const u = await seedUser();
      const res = await runInterview({
        displayName: 'Nora Silva',
        focus: 'both',
        city: 'Miami',
        languages: ['en'],
        personalWhatsappE164: '',
        locale: 'en',
      });
      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe('invalid_phone');
      const [row] = await db.select().from(agentProfile).where(eq(agentProfile.userId, u.id));
      expect(row).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.WA_TRANSPORT;
      else process.env.WA_TRANSPORT = prev;
      invalidateSettingsCache();
    }
  });

  it('allows skipping the personal WhatsApp number when WhatsApp is disabled, while still validating non-empty numbers', async () => {
    const prev = process.env.WA_TRANSPORT;
    process.env.WA_TRANSPORT = 'disabled';
    invalidateSettingsCache();
    try {
      const u = await seedUser();
      const res = await runInterview({
        displayName: 'Nora Silva',
        focus: 'both',
        city: 'Miami',
        languages: ['en'],
        personalWhatsappE164: '',
        locale: 'en',
      });
      expect(res.ok).toBe(true);
      const [row] = await db.select().from(agentProfile).where(eq(agentProfile.userId, u.id));
      expect(row).toBeDefined();
      expect(row!.personalWhatsappE164).toBeNull();

      const bad = await runInterview({
        displayName: 'Nora Silva',
        focus: 'both',
        city: 'Miami',
        languages: ['en'],
        personalWhatsappE164: '12345',
        locale: 'en',
      });
      expect(bad.ok).toBe(false);
      expect(bad.errorCode).toBe('invalid_phone');
    } finally {
      if (prev === undefined) delete process.env.WA_TRANSPORT;
      else process.env.WA_TRANSPORT = prev;
      invalidateSettingsCache();
    }
  });

  it('rejects an empty name', async () => {
    await seedUser();
    const res = await runInterview({
      displayName: '',
      focus: 'both',
      city: 'X',
      languages: [],
      personalWhatsappE164: '+12125550178',
      locale: 'en',
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('invalid_display_name');
  });

  it('rejects an invalid personal WhatsApp number', async () => {
    await seedUser();
    const res = await runInterview({
      displayName: 'Ana Gomez',
      focus: 'both',
      city: 'Recoleta',
      languages: ['es-AR'],
      personalWhatsappE164: '1133334444',
      locale: 'es-AR',
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('invalid_phone');
  });

  it('never changes an existing slug when the interview is rerun with a new name (A2)', async () => {
    const u = await seedUser();
    const first = await runInterview({
      displayName: 'Camila Rossi',
      focus: 'both',
      city: 'Palermo',
      languages: ['es-AR'],
      personalWhatsappE164: '+5491133334444',
      locale: 'es-AR',
    });
    expect(first.ok).toBe(true);
    const [before] = await db.select().from(agentProfile).where(eq(agentProfile.userId, u.id));
    expect(before!.slug).toMatch(/^camila-rossi/);

    const second = await runInterview({
      displayName: 'Camila Rossi de Souza',
      focus: 'both',
      city: 'Palermo',
      languages: ['es-AR'],
      personalWhatsappE164: '+5491133334444',
      locale: 'es-AR',
    });
    expect(second.ok).toBe(true);
    const [after] = await db.select().from(agentProfile).where(eq(agentProfile.userId, u.id));
    expect(after!.slug).toBe(before!.slug);
    expect(after!.displayName).toBe('Camila Rossi de Souza');
    // No previousSlugs churn either: the slug never moved.
    expect(after!.previousSlugs).toEqual(before!.previousSlugs);
  });

  it('rejects a rerun personal WhatsApp that matches the paired work number', async () => {
    const u = await seedUser();
    const first = await runInterview({
      displayName: 'Camila Rossi',
      focus: 'both',
      city: 'Palermo',
      languages: ['es-AR'],
      personalWhatsappE164: '+5491100000000',
      locale: 'es-AR',
    });
    expect(first.ok).toBe(true);
    await db.insert(whatsappSessions).values({
      userId: u.id,
      connectionType: 'meta-cloud',
      phoneNumberId: `pn-${u.id}`,
      displayPhoneNumber: '+5491133334444',
      workJid: '5491133334444@s.whatsapp.net',
    });
    const rerun = await runInterview({
      displayName: 'Camila Rossi',
      focus: 'both',
      city: 'Palermo',
      languages: ['es-AR'],
      personalWhatsappE164: '+5491133334444',
      locale: 'es-AR',
    });
    expect(rerun.ok).toBe(false);
    expect(rerun.errorCode).toBe('same_number');
    const [row] = await db.select().from(agentProfile).where(eq(agentProfile.userId, u.id));
    expect(row!.personalWhatsappE164).toBe('+5491100000000');
  });

  it('still saves a distinct personal WhatsApp on interview rerun', async () => {
    const u = await seedUser();
    await db.insert(whatsappSessions).values({
      userId: u.id,
      displayPhoneNumber: '+5491100000000',
      workJid: '5491100000000@s.whatsapp.net',
    });
    const res = await runInterview({
      displayName: 'Camila Rossi',
      focus: 'listing_side',
      city: 'Palermo',
      languages: ['es-AR'],
      personalWhatsappE164: '+5491133334444',
      locale: 'es-AR',
    });
    expect(res.ok).toBe(true);
    const [row] = await db.select().from(agentProfile).where(eq(agentProfile.userId, u.id));
    expect(row!.personalWhatsappE164).toBe('+5491133334444');
  });
});
