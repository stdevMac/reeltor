import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  agentProfile,
  conversations,
  createOrganization,
  db,
  leadEvents,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  orgMembers,
  users,
} from '@reeltor/db';
import {
  createContactConversation,
  createListing,
  getPublicAgentProfile,
  upsertAgentProfile,
} from '../src';
import type { ContactConversationResult } from '../src';

async function leadRowsFor(userId: string) {
  return db.select().from(leads).where(eq(leads.userId, userId));
}

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(slug = `agent-${rnd()}`): Promise<{
  userId: string;
  slug: string;
}> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug,
    displayName: 'Marketing Demo',
    bio: 'Helping buyers in Recoleta since 2018.',
    personalWhatsappE164: '+5491155555555',
    languages: ['es-AR', 'en'],
  });
  return { userId: u.id, slug };
}

describe('public agent + contact', () => {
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

  describe('getPublicAgentProfile', () => {
    it('returns name, bio, and languages for an existing agent', async () => {
      const { slug } = await seedAgent('jane-recoleta');
      const profile = await getPublicAgentProfile('jane-recoleta');
      expect(profile?.slug).toBe('jane-recoleta');
      expect(profile?.displayName).toBe('Marketing Demo');
      expect(profile?.languages).toContain('es-AR');
    });

    it('returns null for unknown slug', async () => {
      expect(await getPublicAgentProfile('does-not-exist')).toBeNull();
    });

    it('exposes the Wave 5b trust-signal fields', async () => {
      const { userId, slug } = await seedAgent('trust-agent');
      await upsertAgentProfile(userId, {
        slug,
        displayName: 'Trust Agent',
        personalWhatsappE164: '+5491155555555',
        licenseNumber: 'CUCICBA 9999',
        areasServed: ['Palermo', 'Belgrano'],
        instagramHandle: 'trust.agent',
        tiktokHandle: 'trustagent',
        businessHours: 'Lun–Vie 9–18',
        timezone: 'America/Argentina/Buenos_Aires',
      });
      const profile = await getPublicAgentProfile(slug);
      expect(profile?.licenseNumber).toBe('CUCICBA 9999');
      expect(profile?.areasServed).toEqual(['Palermo', 'Belgrano']);
      expect(profile?.instagramHandle).toBe('trust.agent');
      expect(profile?.tiktokHandle).toBe('trustagent');
      expect(profile?.businessHours).toBe('Lun–Vie 9–18');
      expect(profile?.timezone).toBe('America/Argentina/Buenos_Aires');
    });

    // RISK-2 regression guard. The buyer-facing payload MUST never include
    // personalWhatsappE164 or the agent's account email; either of those
    // leaking is a privacy incident, and a select-* query in this code path
    // would silently start exposing them on the next deploy. Asserting the
    // shape keeps the projection an explicit whitelist.
    it('never leaks personalWhatsappE164 or email in the public payload', async () => {
      const { slug } = await seedAgent('leak-guard-agent');
      const profile = await getPublicAgentProfile(slug);
      expect(profile).not.toBeNull();
      const row = profile as Record<string, unknown>;
      expect(row).not.toHaveProperty('personalWhatsapp');
      expect(row).not.toHaveProperty('personalWhatsappE164');
      expect(row).not.toHaveProperty('email');
      // Defence-in-depth: no value in the projection equals the seeded
      // private number / email.
      const values = Object.values(row).map((v) => String(v));
      expect(values).not.toContain('+5491155555555');
      expect(values.some((v) => v.endsWith('@test.local'))).toBe(false);
    });
  });

  describe('createContactConversation', () => {
    it('serializes a Team buyer identity so concurrent assignees create one complete graph', async () => {
      const owner = await seedAgent();
      const teammate = await seedAgent();
      const { org } = await createOrganization({
        ownerUserId: owner.userId,
        name: `Contact concurrency ${rnd()}`,
      });
      await db.insert(orgMembers).values({
        orgId: org.id,
        userId: teammate.userId,
        role: 'agent',
      });
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, teammate.userId));

      const buyerJid = `contact-race-${rnd()}@s.whatsapp.net`;
      // Hold both legacy find-then-insert paths at the INSERT so both observe
      // "no conversation / no lead" before the unique index picks a winner.
      // The fixed path takes its Team-buyer advisory lock before those reads,
      // so the second request never reaches this trigger.
      await db.execute(sql`
        CREATE OR REPLACE FUNCTION reeltor_test_delay_contact_conversation()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.buyer_jid LIKE 'contact-race-%' THEN
            PERFORM pg_sleep(0.15);
          END IF;
          RETURN NEW;
        END;
        $$
      `);
      await db.execute(sql`
        DROP TRIGGER IF EXISTS reeltor_test_delay_contact_conversation ON conversations
      `);
      await db.execute(sql`
        CREATE TRIGGER reeltor_test_delay_contact_conversation
        BEFORE INSERT ON conversations
        FOR EACH ROW EXECUTE FUNCTION reeltor_test_delay_contact_conversation()
      `);

      let outcomes: PromiseSettledResult<ContactConversationResult>[];
      try {
        outcomes = await Promise.allSettled([
          createContactConversation({
            agentSlug: owner.slug,
            contactJid: buyerJid,
            bodyText: 'owner attempt',
          }),
          createContactConversation({
            agentSlug: teammate.slug,
            contactJid: buyerJid,
            bodyText: 'teammate attempt',
          }),
        ]);
      } finally {
        await db.execute(sql`
          DROP TRIGGER IF EXISTS reeltor_test_delay_contact_conversation ON conversations
        `);
        await db.execute(sql`
          DROP FUNCTION IF EXISTS reeltor_test_delay_contact_conversation()
        `);
      }

      expect(
        outcomes.filter((outcome) => outcome.status === 'fulfilled'),
      ).toHaveLength(1);
      const rejected = outcomes.find(
        (outcome) => outcome.status === 'rejected',
      );
      expect(rejected).toMatchObject({ status: 'rejected' });
      if (rejected?.status !== 'rejected') {
        throw new Error('expected one rejected contact');
      }
      expect(rejected.reason).toBeInstanceOf(AssignedRecordCollisionError);

      const teamConversations = await db
        .select()
        .from(conversations)
        .where(
          and(
            eq(conversations.orgId, org.id),
            eq(conversations.buyerJid, buyerJid),
          ),
        );
      expect(teamConversations).toHaveLength(1);
      const graphMessages = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, teamConversations[0]!.id));
      const teamLeads = await db
        .select()
        .from(leads)
        .where(and(eq(leads.orgId, org.id), eq(leads.buyerJid, buyerJid)));
      expect(graphMessages).toHaveLength(1);
      expect(teamLeads).toHaveLength(1);
      expect(teamLeads[0]!.conversationId).toBe(teamConversations[0]!.id);
      expect(teamLeads[0]!.userId).toBe(teamConversations[0]!.userId);
    });

    it('rolls back conversation and message when lead creation fails', async () => {
      const { userId, slug } = await seedAgent();
      const buyerJid = `rollback-contact-${rnd()}`;

      await db.execute(sql`
        CREATE OR REPLACE FUNCTION reeltor_test_reject_contact_lead()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.buyer_jid LIKE 'rollback-contact-%' THEN
            RAISE EXCEPTION 'forced contact lead failure';
          END IF;
          RETURN NEW;
        END;
        $$
      `);
      await db.execute(sql`
        DROP TRIGGER IF EXISTS reeltor_test_reject_contact_lead ON leads
      `);
      await db.execute(sql`
        CREATE TRIGGER reeltor_test_reject_contact_lead
        BEFORE INSERT ON leads
        FOR EACH ROW EXECUTE FUNCTION reeltor_test_reject_contact_lead()
      `);

      try {
        await expect(
          createContactConversation({
            agentSlug: slug,
            contactJid: buyerJid,
            bodyText: 'must roll back',
          }),
        ).rejects.toThrow();
      } finally {
        await db.execute(sql`
          DROP TRIGGER IF EXISTS reeltor_test_reject_contact_lead ON leads
        `);
        await db.execute(sql`
          DROP FUNCTION IF EXISTS reeltor_test_reject_contact_lead()
        `);
      }

      const rolledBackConversations = await db
        .select()
        .from(conversations)
        .where(
          and(
            eq(conversations.userId, userId),
            eq(conversations.buyerJid, buyerJid),
          ),
        );
      expect(rolledBackConversations).toHaveLength(0);
      const orphanMessages = await db
        .select()
        .from(messages)
        .where(sql`${messages.senderJid} = ${buyerJid}`);
      expect(orphanMessages).toHaveLength(0);
    });

    it('creates a new conversation in auto mode + first inbound message', async () => {
      const { userId, slug } = await seedAgent();
      const listing = await createListing(userId, {
        title: 'Recoleta 3 amb',
        status: 'active',
        addressFull: '1',
      });
      const result = await createContactConversation({
        agentSlug: slug,
        listingSlug: listing.slug,
        buyerName: 'Camila',
        buyerLocale: 'es',
        bodyText: '¿está disponible?',
      });

      expect(result.conversation.userId).toBe(userId);
      expect(result.conversation.listingId).toBe(listing.id);
      expect(result.conversation.mode).toBe('web_only');
      expect(result.conversation.buyerJid.startsWith('web:')).toBe(true);

      const inboundMessages = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, result.conversation.id));
      expect(inboundMessages).toHaveLength(1);
      expect(inboundMessages[0]?.direction).toBe('in');
      expect(inboundMessages[0]?.bodyText).toBe('¿está disponible?');
    });

    it('reuses a conversation for the same (user, buyerJid)', async () => {
      const { userId, slug } = await seedAgent();
      const first = await createContactConversation({
        agentSlug: slug,
        contactJid: 'web:fixed-uuid',
        bodyText: 'hello',
      });
      const second = await createContactConversation({
        agentSlug: slug,
        contactJid: 'web:fixed-uuid',
        bodyText: 'again',
      });
      expect(first.conversation.id).toBe(second.conversation.id);
      const allMessages = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, first.conversation.id));
      expect(allMessages).toHaveLength(2);
    });

    it('rejects an unknown supplied listingSlug instead of creating a parentless conversation', async () => {
      const { slug } = await seedAgent();
      await expect(
        createContactConversation({
        agentSlug: slug,
        listingSlug: 'ghost-listing',
        bodyText: 'hi',
        }),
      ).rejects.toThrow(/listing/i);
    });

    it('uses an explicit listingId as authoritative when a legacy slug points at another scoped parent', async () => {
      const { userId, slug } = await seedAgent();
      const [personal] = await db
        .insert(listings)
        .values({
          userId,
          orgId: null,
          slug: `personal-${rnd()}`,
          addressFull: 'Personal parent',
        })
        .returning();
      const { org } = await createOrganization({
        ownerUserId: userId,
        name: 'Contact Parent Team',
      });
      const [team] = await db
        .insert(listings)
        .values({
          userId,
          orgId: org.id,
          slug: `team-${rnd()}`,
          addressFull: 'Team parent',
        })
        .returning();
      await db
        .update(users)
        .set({ activeOrgId: null })
        .where(eq(users.id, userId));

      const result = await createContactConversation({
        agentSlug: slug,
        listingId: team!.id,
        listingSlug: personal!.slug,
        bodyText: 'Team listing inquiry',
      });

      expect(result.conversation.listingId).toBe(team!.id);
      expect(result.conversation.orgId).toBe(org.id);
      expect(result.conversation.listingId).not.toBe(personal!.id);
    });

    it('does not reuse another Team agent conversation for the same contact JID', async () => {
      const owner = await seedAgent();
      const second = await seedAgent();
      const { org } = await createOrganization({
        ownerUserId: owner.userId,
        name: 'Contact Assignment Team',
      });
      await db.insert(orgMembers).values({
        orgId: org.id,
        userId: second.userId,
        role: 'agent',
      });
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, second.userId));
      const buyerJid = '5491100011111@s.whatsapp.net';
      const [ownedByFirst] = await db
        .insert(conversations)
        .values({
          userId: owner.userId,
          orgId: org.id,
          buyerJid,
          lastMessageAt: new Date('2026-07-01T00:00:00Z'),
        })
        .returning();

      await expect(
        createContactConversation({
          agentSlug: second.slug,
          contactJid: buyerJid,
          bodyText: 'must not cross assignment',
        }),
      ).rejects.toThrow(/assigned/i);

      const [unchanged] = await db
        .select()
        .from(conversations)
        .where(eq(conversations.id, ownedByFirst!.id));
      expect(unchanged?.userId).toBe(owner.userId);
      expect(unchanged?.lastMessageAt.toISOString()).toBe(
        '2026-07-01T00:00:00.000Z',
      );
    });

    it('throws for unknown agent slug', async () => {
      await expect(
        createContactConversation({
          agentSlug: 'nope',
          bodyText: 'hi',
        }),
      ).rejects.toThrow(/agent profile not found/);
    });

    it('persists buyerName + buyerLocale on the conversation row', async () => {
      const { userId, slug } = await seedAgent();
      const result = await createContactConversation({
        agentSlug: slug,
        buyerName: 'Ana M.',
        buyerLocale: 'pt-BR',
        bodyText: 'oi',
      });
      const [conv] = await db
        .select()
        .from(conversations)
        .where(
          and(
            eq(conversations.id, result.conversation.id),
            eq(conversations.userId, userId),
          ),
        );
      expect(conv?.buyerName).toBe('Ana M.');
      expect(conv?.buyerLocale).toBe('pt-BR');
    });

    it('seeds a soft lead row keyed on (userId, buyerJid) so the lead bank is populated immediately', async () => {
      const { userId, slug } = await seedAgent();
      const result = await createContactConversation({
        agentSlug: slug,
        buyerName: 'Camila',
        bodyText: 'hola',
      });
      const rows = await leadRowsFor(userId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.buyerJid).toBe(result.conversation.buyerJid);
      expect(rows[0]?.conversationId).toBe(result.conversation.id);
      expect(rows[0]?.state).toBe('soft');
      expect(rows[0]?.preferences).toEqual({});
    });

    it('does not duplicate the lead row on a returning contact', async () => {
      const { userId, slug } = await seedAgent();
      await createContactConversation({
        agentSlug: slug,
        contactJid: 'web:fixed',
        bodyText: 'first',
      });
      await createContactConversation({
        agentSlug: slug,
        contactJid: 'web:fixed',
        bodyText: 'second',
      });
      const rows = await leadRowsFor(userId);
      expect(rows).toHaveLength(1);
    });

    it('updates the lead a merged contact now lives on', async () => {
      const { userId, slug } = await seedAgent();
      const jid = '5491122223333@s.whatsapp.net';
      const [conv] = await db
        .insert(conversations)
        .values({ userId, buyerJid: jid, mode: 'auto', lastMessageAt: new Date(0) })
        .returning();
      const [survivor] = await db
        .insert(leads)
        .values({
          userId,
          buyerJid: 'web:survivor',
          preferences: { beds: 3 },
          dormantAt: new Date(),
        })
        .returning();
      const [merged] = await db
        .insert(leads)
        .values({
          userId,
          buyerJid: jid,
          mergedIntoLeadId: survivor!.id,
          mergedAt: new Date(),
        })
        .returning();
      await createContactConversation({
        agentSlug: slug,
        buyerPhoneE164: '+5491122223333',
        bodyText: 'sigo interesada',
      });
      const rows = await leadRowsFor(userId);
      expect(rows).toHaveLength(2);
      const now = rows.find((l) => l.id === survivor!.id)!;
      expect(now.conversationId).toBe(conv!.id);
      expect(now.lastMessageAt).not.toBeNull();
      expect(now.dormantAt).toBeNull();
      const events = await db.select().from(leadEvents).where(eq(leadEvents.leadId, now.id));
      expect(events.map((e) => [e.kind, e.body])).toEqual([['woken', 'reply']]);
      expect(rows.find((l) => l.id === merged!.id)?.lastMessageAt).toBeNull();
    });

    it('leaves a teammate’s surviving lead on its own thread', async () => {
      const { userId, slug } = await seedAgent();
      const { userId: teammateId } = await seedAgent();
      const { org } = await createOrganization({ ownerUserId: userId, name: 'Merge team' });
      const orgId = org.id;
      await db
        .insert(orgMembers)
        .values({ orgId, userId: teammateId, role: 'agent', status: 'active' });
      const [listing] = await db
        .insert(listings)
        .values({ userId, orgId, slug: `l-${rnd()}`, addressFull: '1 St', status: 'active' })
        .returning();
      const jid = '5491122224444@s.whatsapp.net';
      await db
        .insert(conversations)
        .values({ userId, orgId, listingId: listing!.id, buyerJid: jid, mode: 'auto' });
      const [survivor] = await db
        .insert(leads)
        .values({ userId: teammateId, orgId, buyerJid: 'web:teammate' })
        .returning();
      await db
        .insert(leads)
        .values({ userId, orgId, buyerJid: jid, mergedIntoLeadId: survivor!.id });
      await createContactConversation({
        agentSlug: slug,
        listingId: listing!.id,
        buyerPhoneE164: '+5491122224444',
        bodyText: 'hola',
      });
      const [now] = await db.select().from(leads).where(eq(leads.id, survivor!.id));
      expect(now?.lastMessageAt).not.toBeNull();
      expect(now?.conversationId).toBeNull();
    });

    it('without phone creates a web_only conversation (IS-1)', async () => {
      const { slug } = await seedAgent();
      const result = await createContactConversation({
        agentSlug: slug,
        bodyText: 'hola',
      });
      expect(result.conversation.mode).toBe('web_only');
      expect(result.conversation.buyerJid.startsWith('web:')).toBe(true);
    });

    it('with a matching phone reconciles to the existing WA conversation (IS-1)', async () => {
      const { userId, slug } = await seedAgent();
      const waJid = '5491122222222@s.whatsapp.net';
      const [waConv] = await db
        .insert(conversations)
        .values({
          userId,
          buyerJid: waJid,
          mode: 'auto',
          lastMessageAt: new Date(Date.now() - 60_000),
        })
        .returning();
      if (!waConv) throw new Error('seed WA conv failed');

      const result = await createContactConversation({
        agentSlug: slug,
        buyerPhoneE164: '+5491122222222',
        bodyText: 'desde la web',
      });

      // No new conversation row — the message landed on the existing WA thread.
      expect(result.conversation.id).toBe(waConv.id);
      const allConvs = await db
        .select()
        .from(conversations)
        .where(eq(conversations.userId, userId));
      expect(allConvs).toHaveLength(1);
      const msgs = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, waConv.id));
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.bodyText).toBe('desde la web');
    });

    it('with an unmatched phone creates a web_only conversation (IS-1)', async () => {
      const { slug } = await seedAgent();
      const result = await createContactConversation({
        agentSlug: slug,
        buyerPhoneE164: '+5491199999999',
        bodyText: 'sin match',
      });
      expect(result.conversation.mode).toBe('web_only');
      expect(result.conversation.buyerJid.startsWith('web:')).toBe(true);
    });
  });
});
