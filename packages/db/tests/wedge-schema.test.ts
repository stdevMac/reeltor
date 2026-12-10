import { describe, it, expect, beforeEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/client';
import {
  agentProfile,
  conversations,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  users,
  videos,
  whatsappSessions,
} from '../src/schema';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

async function seedAgentProfile(userId: string, slug = `agent-${rnd()}`) {
  const [row] = await db
    .insert(agentProfile)
    .values({
      userId,
      slug,
      displayName: 'Agente Demo',
      personalWhatsappE164: '+5491155555555',
      languages: ['es-AR', 'en'],
    })
    .returning();
  if (!row) throw new Error('agent_profile seed failed');
  return row;
}

async function seedListing(userId: string, slug = `listing-${rnd()}`) {
  const [row] = await db
    .insert(listings)
    .values({
      userId,
      slug,
      status: 'active',
      addressFull: 'Av. Santa Fe 1234, Recoleta, CABA',
      addressPublicPart: 'Recoleta, CABA',
      priceCents: 28_000_000,
      currency: 'USD',
      beds: 2,
      baths: 1,
      m2: 65,
      fieldVisibility: {
        addressFull: 'private',
        priceCents: 'public',
        beds: 'public',
        baths: 'public',
      },
    })
    .returning();
  if (!row) throw new Error('listing seed failed');
  return row;
}

describe('wedge schema', () => {
  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(whatsappSessions);
    await db.delete(agentProfile);
    await db.delete(videos);
    await db.delete(users);
  });

  describe('agent_profile', () => {
    it('round-trips a profile with languages array and E.164 phone', async () => {
      const userId = await seedUser();
      const profile = await seedAgentProfile(userId, `agent-${rnd()}`);
      expect(profile.languages).toEqual(['es-AR', 'en']);
      expect(profile.personalWhatsappE164).toBe('+5491155555555');
    });

    it('enforces unique slug across all agents', async () => {
      const a = await seedUser();
      const b = await seedUser();
      await seedAgentProfile(a, 'same-slug');
      await expect(seedAgentProfile(b, 'same-slug')).rejects.toThrow();
    });

    it('enforces one profile per user', async () => {
      const userId = await seedUser();
      await seedAgentProfile(userId);
      await expect(seedAgentProfile(userId)).rejects.toThrow();
    });

    it('tone_summary column exists and is nullable (Track 6)', async () => {
      // Schema-level check: the column is present, has type text, and allows NULL.
      const rows = await db.execute<{
        column_name: string;
        data_type: string;
        is_nullable: string;
      }>(
        sql`SELECT column_name, data_type, is_nullable
            FROM information_schema.columns
            WHERE table_name = 'agent_profile'
              AND column_name = 'tone_summary'`,
      );
      const list = Array.from(rows as unknown as Iterable<{
        column_name: string;
        data_type: string;
        is_nullable: string;
      }>);
      expect(list.length).toBe(1);
      expect(list[0]?.data_type).toBe('text');
      expect(list[0]?.is_nullable).toBe('YES');
    });

    it('0115 adds nullable ai_name/ai_tone to agent_profile', async () => {
      const rows = await db.execute<{
        column_name: string;
        is_nullable: string;
      }>(
        sql`SELECT column_name, is_nullable
            FROM information_schema.columns
            WHERE table_name = 'agent_profile'
              AND column_name IN ('ai_name', 'ai_tone')
            ORDER BY column_name`,
      );
      const list = Array.from(rows as unknown as Iterable<{
        column_name: string;
        is_nullable: string;
      }>);
      expect(list.map((r) => r.column_name)).toEqual(['ai_name', 'ai_tone']);
      expect(list.every((r) => r.is_nullable === 'YES')).toBe(true);
    });

    it('0116 adds a nullable jsonb qualification_questions column', async () => {
      const rows = await db.execute<{
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }>(
        sql`SELECT data_type, is_nullable, column_default
            FROM information_schema.columns
            WHERE table_name = 'agent_profile' AND column_name = 'qualification_questions'`,
      );
      const list = Array.from(rows as unknown as Iterable<{
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }>);
      expect(list).toHaveLength(1);
      expect(list[0]!.data_type).toBe('jsonb');
      expect(list[0]!.is_nullable).toBe('YES');
      expect(list[0]!.column_default).toBeNull();
    });

    it('round-trips a NULL tone_summary by default (Track 6)', async () => {
      const userId = await seedUser();
      const profile = await seedAgentProfile(userId, `agent-${rnd()}`);
      expect(profile.toneSummary).toBeNull();
    });

    it('persists a tone_summary when provided (Track 6)', async () => {
      const userId = await seedUser();
      const [row] = await db
        .insert(agentProfile)
        .values({
          userId,
          slug: `tone-${rnd()}`,
          displayName: 'Tone Demo',
          personalWhatsappE164: '+5491155556666',
          toneSummary:
            'Warm, direct, no jargon. Loves the phrase "let me take a look".',
        })
        .returning();
      expect(row?.toneSummary).toMatch(/let me take a look/);
    });
  });

  describe('whatsapp_sessions', () => {
    it('round-trips Kapso coexistence fields', async () => {
      const userId = await seedUser();
      const [row] = await db
        .insert(whatsappSessions)
        .values({
          userId,
          workJid: '5491111111111@s.whatsapp.net',
          kapsoCustomerId: 'cus_1',
          phoneNumberId: 'pn_1',
          displayPhoneNumber: '+5491111111111',
          webhookSecretEncrypted: 'enc-envelope',
        })
        .returning();
      expect(row?.phoneNumberId).toBe('pn_1');
      expect(row?.displayPhoneNumber).toBe('+5491111111111');
      expect(row?.connectionType).toBe('coexistence'); // column default
      expect(row?.kapsoCustomerId).toBe('cus_1');
      expect(row?.webhookSecretEncrypted).toBe('enc-envelope');
    });

    it('one session row per user', async () => {
      const userId = await seedUser();
      await db.insert(whatsappSessions).values({ userId });
      await expect(
        db.insert(whatsappSessions).values({ userId }),
      ).rejects.toThrow();
    });
  });

  describe('listings', () => {
    it('round-trips field_visibility as JSON', async () => {
      const userId = await seedUser();
      const listing = await seedListing(userId);
      expect(listing.fieldVisibility?.addressFull).toBe('private');
      expect(listing.fieldVisibility?.priceCents).toBe('public');
    });

    it('enforces unique slug per user', async () => {
      const a = await seedUser();
      const b = await seedUser();
      await seedListing(a, 'same-listing');
      // same slug, different user — allowed
      await seedListing(b, 'same-listing');
      // same slug, same user — rejected
      await expect(seedListing(a, 'same-listing')).rejects.toThrow();
    });
  });

  describe('listing_photos', () => {
    it('cascade-deletes when listing is deleted', async () => {
      const userId = await seedUser();
      const listing = await seedListing(userId);
      await db.insert(listingPhotos).values({
        listingId: listing.id,
        orderIndex: 0,
        r2Key: 'photos/abc.jpg',
      });
      await db.delete(listings).where(eq(listings.id, listing.id));
      const remaining = await db
        .select()
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, listing.id));
      expect(remaining.length).toBe(0);
    });
  });

  describe('conversations + messages', () => {
    it('cascade-deletes messages when conversation is deleted', async () => {
      const userId = await seedUser();
      const [conv] = await db
        .insert(conversations)
        .values({
          userId,
          buyerJid: '5491122222222@s.whatsapp.net',
          buyerName: 'Camila R.',
          buyerLocale: 'es',
          mode: 'auto',
          lastMessageAt: new Date(),
        })
        .returning();
      if (!conv) throw new Error('conversation seed failed');

      await db.insert(messages).values({
        conversationId: conv.id,
        direction: 'in',
        senderJid: '5491122222222@s.whatsapp.net',
        bodyText: '¿está disponible?',
      });

      await db.delete(conversations).where(eq(conversations.id, conv.id));
      const remaining = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conv.id));
      expect(remaining.length).toBe(0);
    });
  });

  describe('leads', () => {
    it('one lead per (user, buyer_jid)', async () => {
      const userId = await seedUser();
      const buyerJid = '5491133333333@s.whatsapp.net';
      await db.insert(leads).values({
        userId,
        buyerJid,
        state: 'soft',
        preferences: { neighborhoods: ['Recoleta'] },
      });
      await expect(
        db.insert(leads).values({
          userId,
          buyerJid,
          state: 'soft',
          preferences: {},
        }),
      ).rejects.toThrow();
    });

    it('round-trips preferences JSON', async () => {
      const userId = await seedUser();
      const [row] = await db
        .insert(leads)
        .values({
          userId,
          buyerJid: '5491144444444@s.whatsapp.net',
          state: 'qualified',
          preferences: {
            budgetMaxUsd: 280000,
            beds: 2,
            neighborhoods: ['Recoleta', 'Palermo'],
          },
        })
        .returning();
      expect(row?.preferences?.budgetMaxUsd).toBe(280000);
      expect(row?.preferences?.neighborhoods).toContain('Recoleta');
    });
  });

  describe('match_scores', () => {
    it('one score per (listing, lead)', async () => {
      const userId = await seedUser();
      const listing = await seedListing(userId);
      const [lead] = await db
        .insert(leads)
        .values({
          userId,
          buyerJid: '5491155556666@s.whatsapp.net',
          state: 'qualified',
          preferences: {},
        })
        .returning();
      if (!lead) throw new Error('lead seed failed');

      await db.insert(matchScores).values({
        listingId: listing.id,
        leadId: lead.id,
        score: 87,
        reasoning: { matched: ['neighborhood', 'beds'] },
      });

      await expect(
        db.insert(matchScores).values({
          listingId: listing.id,
          leadId: lead.id,
          score: 50,
          reasoning: {},
        }),
      ).rejects.toThrow();
    });

    it('score bounded 0–100 via check constraint', async () => {
      const userId = await seedUser();
      const listing = await seedListing(userId);
      const [lead] = await db
        .insert(leads)
        .values({
          userId,
          buyerJid: '5491177778888@s.whatsapp.net',
          state: 'soft',
          preferences: {},
        })
        .returning();
      if (!lead) throw new Error('lead seed failed');

      await expect(
        db.insert(matchScores).values({
          listingId: listing.id,
          leadId: lead.id,
          score: 150,
          reasoning: {},
        }),
      ).rejects.toThrow();
    });
  });

  describe('indexes', () => {
    it('conversation lookup by (user_id, last_message_at) returns recent first', async () => {
      const userId = await seedUser();
      const now = Date.now();
      const older = new Date(now - 60_000);
      const newer = new Date(now);

      const [a] = await db
        .insert(conversations)
        .values({
          userId,
          buyerJid: 'a@s.whatsapp.net',
          mode: 'auto',
          lastMessageAt: older,
        })
        .returning();
      const [b] = await db
        .insert(conversations)
        .values({
          userId,
          buyerJid: 'b@s.whatsapp.net',
          mode: 'auto',
          lastMessageAt: newer,
        })
        .returning();

      const rows = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.userId, userId))
        .orderBy(sql`${conversations.lastMessageAt} desc`);

      expect(rows[0]?.id).toBe(b?.id);
      expect(rows[1]?.id).toBe(a?.id);
    });
  });
});
