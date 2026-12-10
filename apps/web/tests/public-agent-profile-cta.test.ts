/**
 * Tests for the /<locale>/u/[slug] public agent profile contact CTA (M2).
 *
 * Bug: the page rendered a "message agent" CTA (header WhatsApp button +
 * the EmptyListings `#message-agent` anchor) even for an agent with NO
 * business WhatsApp, NO personal WhatsApp, and NO listings — a dead promise
 * (the anchor pointed at a header CTA that itself never rendered).
 *
 * Fix: a single nullable `ctaHref` derived from the BUSINESS WhatsApp ONLY
 * (whatsapp_sessions workJid → E.164). The agent's PERSONAL WhatsApp is never
 * used — exposing it on this indexable public surface is a PII leak (mirrors
 * H2, which removed the same personal-number fallback from /v). Both the header
 * CTA and the EmptyListings button render ONLY when `ctaHref` is non-null.
 *
 * Approach mirrors public-videos-route.test.ts: real local Postgres
 * (reeltor_test) seed of agent + listings, mocked R2 presign. The page is a
 * server component, so we additionally stub next-intl/server (returns the key
 * path as a string — we only assert on anchors/hrefs, not copy) and
 * next/navigation, then renderToStaticMarkup the awaited element tree.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  agentProfile,
  conversations,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  users,
  videoEvents,
  videos,
  whatsappSessions,
} from '@reeltor/db';

// ── mock R2 presign BEFORE the page module is imported ───────────────────────
vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: vi.fn(async (key: string) => `https://r2.test/${key}`),
  getObjectBuffer: vi.fn(),
  presignDownload: vi.fn(),
  presignUpload: vi.fn(),
  putObject: vi.fn(),
  putFile: vi.fn(),
  publicAssetUrl: vi.fn(),
}));

// next-intl/server — return the key path as a literal string. The CTA assertions
// only care about element/href presence, never the rendered copy.
vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace?: string } = {}) =>
    (key: string) => (namespace ? `${namespace}.${key}` : key),
}));

// next/navigation — the page calls notFound()/permanentRedirect() which throw
// in the real runtime; surface them as throwers so an unexpected call fails loud.
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound() called');
  },
  permanentRedirect: (to: string) => {
    throw new Error(`permanentRedirect(${to}) called`);
  },
}));

import PublicAgentPage from '../src/app/[locale]/u/[slug]/page';

function rnd(): string {
  return Math.random().toString(36).slice(2, 10);
}

async function seedAgent(opts: {
  personalWhatsapp?: string | null;
}): Promise<{ userId: string; slug: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  const slug = `agent-${rnd()}`;
  await db.insert(agentProfile).values({
    userId: u.id,
    slug,
    displayName: 'Demo Agent',
    personalWhatsappE164: opts.personalWhatsapp ?? null,
    languages: ['es-AR'],
  });
  return { userId: u.id, slug };
}

async function seedBusinessWhatsapp(userId: string): Promise<void> {
  await db.insert(whatsappSessions).values({
    userId,
    workJid: '5491145558821@s.whatsapp.net',
  });
}

async function seedActiveListing(userId: string): Promise<void> {
  await db.insert(listings).values({
    userId,
    slug: `s-${rnd()}`,
    publicSlug: `pub-${rnd()}`,
    status: 'active',
    propertyType: 'apartment',
    addressFull: '742 Evergreen Terrace',
    neighborhood: 'Palermo',
    priceCents: 10_000_000,
    currency: 'USD',
  });
}

async function renderPage(slug: string): Promise<string> {
  const element = await PublicAgentPage({
    params: Promise.resolve({ locale: 'en', slug }),
  });
  return renderToStaticMarkup(element);
}

async function clearAll(): Promise<void> {
  await db.delete(matchScores);
  await db.delete(leads);
  await db.delete(messages);
  await db.delete(conversations);
  await db.delete(listingPhotos);
  await db.delete(videoEvents);
  await db.delete(videos);
  await db.delete(listings);
  await db.delete(whatsappSessions);
  await db.delete(agentProfile);
  await db.delete(users);
}

describe('/u/[slug] contact CTA visibility (M2)', () => {
  beforeEach(async () => {
    await clearAll();
  });

  it('renders the header WhatsApp CTA when the agent has a business WhatsApp + listings', async () => {
    const { userId, slug } = await seedAgent({ personalWhatsapp: null });
    await seedBusinessWhatsapp(userId);
    await seedActiveListing(userId);

    const html = await renderPage(slug);
    expect(html).toContain('id="message-agent"');
    expect(html).toContain('https://wa.me/5491145558821');
  });

  it('renders NO CTA from the personal WhatsApp number (PII): no business number → no CTA', async () => {
    // The agent has a PERSONAL WhatsApp set but NO paired business number.
    // The personal line must never surface on this indexable public surface
    // (the H2 privacy rule), so the CTA stays hidden and the raw number never
    // appears anywhere in the markup.
    const { slug } = await seedAgent({ personalWhatsapp: '+5491133334444' });
    // No business WhatsApp, no listings.

    const html = await renderPage(slug);
    expect(html).not.toContain('id="message-agent"');
    expect(html).not.toContain('href="#message-agent"');
    expect(html).not.toContain('wa.me');
    // The personal number must not leak in any form (e.g. JSON-LD telephone).
    expect(html).not.toContain('5491133334444');
  });

  it('renders NO contact CTA when there is no working target (no WhatsApp + no listings)', async () => {
    const { slug } = await seedAgent({ personalWhatsapp: null });
    // No business WhatsApp, no personal WhatsApp, no listings.

    const html = await renderPage(slug);
    // Neither the header CTA anchor nor the EmptyListings dead-link button.
    expect(html).not.toContain('id="message-agent"');
    expect(html).not.toContain('href="#message-agent"');
    expect(html).not.toContain('wa.me');
    expect(html).toContain('publicSite.noListingsBuyerBodyNoWhatsapp');
    expect(html).not.toContain('publicSite.noListingsBuyerBody<');
  });
});
