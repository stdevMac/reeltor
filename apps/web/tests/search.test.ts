import { beforeEach, describe, it, expect } from 'vitest';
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
} from '@reeltor/db';
import { searchWorkspace } from '@/lib/search';

// The < 2-char short-circuit returns before any DB query, so it's safe to
// assert without a database. Guards the R11 behaviour that a bare "/" or a
// single keystroke keeps the palette showing nav destinations (no content
// query fired).
describe('searchWorkspace query guard', () => {
  it('returns [] for an empty query without hitting the database', async () => {
    expect(await searchWorkspace('user-1', '')).toEqual([]);
  });

  it('returns [] for a single-character query', async () => {
    expect(await searchWorkspace('user-1', 'a')).toEqual([]);
    expect(await searchWorkspace('user-1', '  x  ')).toEqual([]);
  });
});

function rnd(): string {
  return Math.random().toString(36).slice(2, 10);
}

async function seedAgent(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@search-test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Search Agent',
  });
  return u.id;
}

// D-g (L49 / L50) — DB-backed search hygiene.
describe('searchWorkspace — sample exclusion + LIKE escaping (D-g)', () => {
  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  it('excludes conversations linked to a SAMPLE listing (L49)', async () => {
    const userId = await seedAgent();
    const [sample] = await db
      .insert(listings)
      .values({
        userId,
        slug: `lst-${rnd()}`,
        status: 'active',
        isSample: true,
        addressFull: 'Sample St 1',
      })
      .returning();
    const [real] = await db
      .insert(listings)
      .values({
        userId,
        slug: `lst-${rnd()}`,
        status: 'active',
        isSample: false,
        addressFull: 'Real St 1',
      })
      .returning();
    await db.insert(conversations).values({
      userId,
      listingId: sample!.id,
      buyerName: 'Zztopper',
      buyerJid: `${rnd()}@s.whatsapp.net`,
    });
    await db.insert(conversations).values({
      userId,
      listingId: real!.id,
      buyerName: 'Zztopper',
      buyerJid: `${rnd()}@s.whatsapp.net`,
    });

    const hits = await searchWorkspace(userId, 'Zztopper');
    const convoHits = hits.filter((h) => h.kind === 'conversation');
    // Only the conversation on the real listing surfaces; the sample one is hidden.
    expect(convoHits).toHaveLength(1);
  });

  it('keeps conversations with no linked listing visible (L49)', async () => {
    const userId = await seedAgent();
    await db.insert(conversations).values({
      userId,
      listingId: null,
      buyerName: 'Orphanbuyer',
      buyerJid: `${rnd()}@s.whatsapp.net`,
    });
    const hits = await searchWorkspace(userId, 'Orphanbuyer');
    expect(hits.filter((h) => h.kind === 'conversation')).toHaveLength(1);
  });

  it('treats LIKE metacharacters as literals (L50)', async () => {
    const userId = await seedAgent();
    await db.insert(listings).values({
      userId,
      slug: `lst-${rnd()}`,
      status: 'active',
      addressFull: '50% off Avenue',
      addressPublicPart: '50% off Avenue',
    });
    await db.insert(listings).values({
      userId,
      slug: `lst-${rnd()}`,
      status: 'active',
      addressFull: '5000 Plain Avenue',
      addressPublicPart: '5000 Plain Avenue',
    });
    // "50%" must match ONLY the literal "50% off" row, not "5000..." — if % is
    // not escaped, the trailing % wildcard makes "50%" match "5000 Plain".
    const hits = await searchWorkspace(userId, '50%');
    const listingHits = hits.filter((h) => h.kind === 'listing');
    expect(listingHits).toHaveLength(1);
    expect(listingHits[0]?.label).toBe('50% off Avenue');
  });

  it('finds listings and buyers typed without accents, and by title', async () => {
    const userId = await seedAgent();
    await db.insert(listings).values({
      userId,
      slug: `lst-${rnd()}`,
      status: 'active',
      title: 'Ático luminoso',
      addressFull: 'Güemes 100',
    });
    await db.insert(conversations).values({
      userId,
      buyerName: 'María Núñez',
      buyerJid: `${rnd()}@s.whatsapp.net`,
    });
    for (const q of ['guemes', 'atico', 'ÁTICO']) {
      const [hit] = await searchWorkspace(userId, q);
      expect(hit).toMatchObject({ kind: 'listing', label: 'Ático luminoso', own: true });
    }
    expect(await searchWorkspace(userId, 'maria nunez')).toMatchObject([
      { kind: 'conversation', label: 'María Núñez' },
    ]);
  });
});
